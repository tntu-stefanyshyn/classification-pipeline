import { Types } from 'mongoose';
import { GraphStructure } from '../classes/GraphStructure';
import { GraphNode } from '../classes/GraphNode';
import { GraphNodeInput } from '../classes/GraphNodeInput';
import { GraphStageSelectionInput } from '../classes/GraphStageSelectionInput';
import { GraphNodeSetting } from '../classes/GraphNodeSetting';
import { CLASSIFICATION_STAGE_VALUES, ClassificationStage } from '../classes/ClassificationStage';
import { GraphStructureModel } from '../models/GraphStructureModel';
import { Technology } from '../../technologies/classes/Technology';
import { TechnologyManager } from '../../technologies/services/TechnologyManager';
import { GraphStructureSettings } from '../classes/GraphStructureSettings';
import { COMPUTATION_QUEUE_VALUES } from '../../computations/classes/ComputationQueue';
import { ComputationMode } from '../classes/ComputationMode';

type TechnologyIndex = {
  byStage: Map<ClassificationStage, Technology[]>;
  byStageName: Map<string, Technology>;
  byStageAlias: Map<string, Technology>;
  byName: Map<string, Technology>;
  byAlias: Map<string, Technology>;
};

const DEFAULT_NODE_TYPE = 'technology';
const DEFAULT_FOLDS = 5;
const MAX_FOLDS = 20;
const DEFAULT_HYPER_OPTIMIZATION_MINUTES_PER_PIPELINE = 30;
const DEFAULT_PREDICT_DATA_PERCENT = 20;
const DISPLAY_NAME_SEPARATOR = ' / ';

export class GraphManager {
  private readonly technologyManager = new TechnologyManager();

  private getTechnologyLabel(technology: Technology): string {
    const displayName = technology.displayName?.trim();
    return displayName || technology.name;
  }

  private getTechnologyAliases(technology: Pick<Technology, 'displayName' | 'name'>): string[] {
    const aliases = new Set<string>();
    const addAlias = (value?: string | null) => {
      const normalizedValue = value?.trim() ?? '';
      if (normalizedValue) aliases.add(normalizedValue);
    };

    addAlias(technology.name);
    addAlias(technology.displayName);

    const displayName = technology.displayName?.trim() ?? '';
    if (displayName.includes(DISPLAY_NAME_SEPARATOR)) {
      displayName
        .split(DISPLAY_NAME_SEPARATOR)
        .map((part) => part.trim())
        .filter(Boolean)
        .forEach(addAlias);
    }

    return Array.from(aliases);
  }

  async getById(_id: Types.ObjectId | string): Promise<GraphStructure> {
    const graph = await GraphStructureModel.findOne({ _id });
    if (!graph) throw new Error('Граф не знайдено');
    return graph;
  }

  async getByExperimentId(experimentId: Types.ObjectId | string): Promise<GraphStructure> {
    const graph = await GraphStructureModel.findOne({ experimentId });
    if (!graph) throw new Error('Граф не знайдено');
    return graph;
  }

  async createDefaultGraph(experimentId: Types.ObjectId): Promise<void> {
    await GraphStructureModel.create({ experimentId });
  }

  async updateGraph(
    experimentId: Types.ObjectId | string,
    nodes: GraphNodeInput[]
  ): Promise<GraphStructure> {
    // Checked in this order: the classification at every leaf, then the construction rules.
    this.validateLeafClassification(nodes);
    this.validateStageOrder(nodes);
    await GraphStructureModel.updateOne({ experimentId }, { $set: { nodes } }).exec();

    return this.getByExperimentId(experimentId);
  }

  async updateComputationMode(
    experimentId: Types.ObjectId | string,
    computationMode: ComputationMode
  ): Promise<GraphStructure> {
    await GraphStructureModel.updateOne(
      { experimentId },
      { $set: { computationMode } },
      { upsert: true }
    );

    return this.getByExperimentId(experimentId);
  }

  async updateGraphSettings(
    experimentId: Types.ObjectId | string,
    settings: GraphStructureSettings
  ): Promise<GraphStructure> {
    const normalizedSettings = this.normalizeGraphSettings(settings);
    await GraphStructureModel.updateOne(
      { experimentId },
      { $set: { settings: normalizedSettings } }
    ).exec();

    return this.getByExperimentId(experimentId);
  }

  async generateGraphFromSelections(
    experimentId: Types.ObjectId | string,
    selections: GraphStageSelectionInput[]
  ): Promise<GraphStructure> {
    const selectionMap = new Map<ClassificationStage, Set<string>>();
    selections.forEach((selection) => {
      const ids = Array.isArray(selection.technologyIds) ? selection.technologyIds : [];
      const normalized = ids.map((id) => id.trim()).filter(Boolean);
      if (normalized.length === 0) return;
      const set = selectionMap.get(selection.stage) ?? new Set<string>();
      normalized.forEach((id) => set.add(id));
      selectionMap.set(selection.stage, set);
    });

    const classificationIds = selectionMap.get(ClassificationStage.CLASSIFICATION);
    if (!classificationIds || classificationIds.size === 0) {
      throw new Error('Фінальний етап має містити щонайменше одну технологію класифікації.');
    }

    const technologies = await this.technologyManager.list();
    const technologyById = new Map<string, Technology>();
    technologies.forEach((technology) => {
      technologyById.set(String(technology._id), technology);
    });

    const stageTechnologiesByStage = new Map<ClassificationStage, Technology[]>();
    CLASSIFICATION_STAGE_VALUES.forEach((stage) => {
      const ids = Array.from(selectionMap.get(stage) ?? []);
      if (ids.length === 0) {
        stageTechnologiesByStage.set(stage, []);
        return;
      }
      const stageTechnologies: Technology[] = [];
      ids.forEach((id) => {
        if (!Types.ObjectId.isValid(id)) {
          throw new Error(`Некоректний ідентифікатор технології: ${id}`);
        }
        const technology = technologyById.get(id);
        if (!technology) {
          throw new Error(`Технологію не знайдено: ${id}`);
        }
        if (technology.stage !== stage) {
          throw new Error(`Технологія "${technology.name}" не відповідає етапу ${stage}.`);
        }
        stageTechnologies.push(technology);
      });
      stageTechnologiesByStage.set(stage, stageTechnologies);
    });

    const nodes: GraphNodeInput[] = [];
    let parentIds: Array<string | null> = [null];

    CLASSIFICATION_STAGE_VALUES.forEach((stage) => {
      const stageTechnologies = stageTechnologiesByStage.get(stage) ?? [];
      if (stageTechnologies.length === 0) {
        if (stage === ClassificationStage.CLASSIFICATION) {
          throw new Error('Фінальний етап має містити щонайменше одну технологію класифікації.');
        }
        return;
      }

      const nextParentIds: Array<string | null> = [];
      const createNode = (parentId: string | null, technology: Technology) => {
        const nodeId = new Types.ObjectId().toHexString();
        const settings = this.buildSettingsForTechnology(technology, undefined);
        nodes.push({
          _id: nodeId,
          label: this.getTechnologyLabel(technology),
          stage,
          technology: technology.name,
          type: DEFAULT_NODE_TYPE,
          parentId: parentId ?? undefined,
          settings,
        });
        nextParentIds.push(nodeId);
      };

      parentIds.forEach((parentId) => {
        stageTechnologies.forEach((technology) => createNode(parentId, technology));
      });

      if (stage !== ClassificationStage.CLASSIFICATION) {
        nextParentIds.push(...parentIds);
      }

      parentIds = nextParentIds;
    });

    return this.updateGraph(experimentId, nodes);
  }

  private async normalizeGraphNodes(nodes: GraphNodeInput[]): Promise<GraphNode[]> {
    const technologies = await this.technologyManager.list();
    const { byStageName, byStageAlias, byName, byAlias } = this.buildTechnologyIndex(technologies);

    const idMap = new Map<string, Types.ObjectId>();
    const rawIds = new Set<string>();
    nodes.forEach((node) => {
      const rawId = node._id.trim();
      if (!rawId) throw new Error('Graph node _id is required');
      if (rawIds.has(rawId)) {
        throw new Error(`Graph node _id must be unique: ${rawId}`);
      }
      rawIds.add(rawId);
      const objectId = Types.ObjectId.isValid(rawId)
        ? new Types.ObjectId(rawId)
        : new Types.ObjectId();
      idMap.set(rawId, objectId);
    });

    const normalized = nodes.map((node) => {
      const rawId = node._id.trim();
      const nodeId = idMap.get(rawId);
      if (!nodeId) throw new Error('Graph node _id is required');

      const label = node.label?.trim() ?? '';
      const rawTechnology = typeof node.technology === 'string' ? node.technology.trim() : '';
      const candidateTechnology = rawTechnology || label;
      if (!candidateTechnology) {
        throw new Error('Graph node technology is required');
      }

      let stage = node.stage ?? null;
      let technology: Technology | null = null;
      if (stage) {
        if (!CLASSIFICATION_STAGE_VALUES.includes(stage)) {
          throw new Error(`Unsupported classification stage for node ${nodeId.toHexString()}`);
        }
        technology =
          byStageName.get(`${stage}:${candidateTechnology}`) ??
          byStageAlias.get(`${stage}:${candidateTechnology}`) ??
          null;
      } else {
        technology = byName.get(candidateTechnology) ?? byAlias.get(candidateTechnology) ?? null;
        if (technology) stage = technology.stage;
      }

      if (!stage) {
        throw new Error('Graph node stage is required');
      }
      if (!technology) {
        throw new Error(`Unsupported technology for stage ${stage}`);
      }

      const parentIdRaw = typeof node.parentId === 'string' ? node.parentId.trim() : '';
      const parentId = parentIdRaw ? idMap.get(parentIdRaw) : undefined;
      if (parentIdRaw && !parentId) {
        throw new Error(`Parent node not found for ${nodeId.toHexString()}`);
      }
      if (parentId && parentId.toHexString() === nodeId.toHexString()) {
        throw new Error(`Graph node cannot reference itself: ${nodeId.toHexString()}`);
      }

      const rawType = typeof node.type === 'string' ? node.type.trim() : '';
      const type = rawType || DEFAULT_NODE_TYPE;
      const settings = this.buildSettingsForTechnology(technology, node.settings);

      return {
        _id: nodeId,
        label: this.getTechnologyLabel(technology),
        stage,
        technology: technology.name,
        settings,
        type,
        parentId,
      };
    });

    return normalized;
  }

  private normalizeGraphSettings(settings: GraphStructureSettings): GraphStructureSettings {
    if (!settings) {
      throw new Error('Graph settings are required.');
    }

    const metrics = settings.metrics;
    if (!metrics) {
      throw new Error('Graph metrics are required.');
    }

    const accuracy = Number(metrics.accuracy);
    const f1 = Number(metrics.f1);
    const rocAuc = Number(metrics.rocAuc);
    const ntps = Number(metrics.ntps);

    const weights = [
      { key: 'accuracy', value: accuracy },
      { key: 'f1', value: f1 },
      { key: 'rocAuc', value: rocAuc },
      { key: 'ntps', value: ntps },
    ];

    weights.forEach((weight) => {
      if (!Number.isFinite(weight.value)) {
        throw new Error(`Metric weight "${weight.key}" must be a number.`);
      }
      if (weight.value < 0 || weight.value > 1) {
        throw new Error(`Metric weight "${weight.key}" must be between 0 and 1.`);
      }
    });

    const sum = accuracy + f1 + rocAuc + ntps;
    if (Math.abs(sum - 1) > 0.0001) {
      throw new Error('Сума ваг метрик має дорівнювати 1.');
    }

    if (!Array.isArray(settings.queues)) {
      throw new Error('Computation queues must be an array.');
    }

    const normalizedQueues = settings.queues.filter((queue) =>
      COMPUTATION_QUEUE_VALUES.includes(queue)
    );
    if (normalizedQueues.length !== settings.queues.length) {
      throw new Error('Unsupported computation queue value.');
    }

    const uniqueQueues = Array.from(new Set(normalizedQueues));
    if (uniqueQueues.length === 0) {
      throw new Error('Потрібно обрати хоча б один тип обчислень.');
    }

    const folds = Number.isFinite(Number(settings.folds))
      ? Math.trunc(Number(settings.folds))
      : DEFAULT_FOLDS;
    if (folds < 1) {
      throw new Error('Кількість кроків перехресної валідації має бути більшою за 0.');
    }
    if (folds > MAX_FOLDS) {
      throw new Error(
        `Кількість кроків перехресної валідації має бути не більшою за ${MAX_FOLDS}.`
      );
    }

    const hyperOptimizationMinutesPerPipeline = Number.isFinite(
      Number(settings.hyperOptimizationMinutesPerPipeline)
    )
      ? Math.trunc(Number(settings.hyperOptimizationMinutesPerPipeline))
      : DEFAULT_HYPER_OPTIMIZATION_MINUTES_PER_PIPELINE;
    if (hyperOptimizationMinutesPerPipeline < 1) {
      throw new Error('Час гіпероптимізації для одного конвеєра має бути більшим за 0 хвилин.');
    }

    const predictDataPercent = Number.isFinite(Number(settings.predictDataPercent))
      ? Math.trunc(Number(settings.predictDataPercent))
      : DEFAULT_PREDICT_DATA_PERCENT;
    if (predictDataPercent < 1 || predictDataPercent > 99) {
      throw new Error('Відсоток даних для предікту має бути цілим числом від 1 до 99.');
    }

    const windowSamples = this.normalizeOptionalNumber(settings.windowSamples);
    if (windowSamples !== undefined && (!Number.isInteger(windowSamples) || windowSamples < 2)) {
      throw new Error('Довжина вікна має бути цілим числом відліків, не меншим за 2.');
    }
    const windowGapSamples = this.normalizeOptionalNumber(settings.windowGapSamples);
    if (
      windowGapSamples !== undefined &&
      (!Number.isInteger(windowGapSamples) || windowGapSamples < 1)
    ) {
      throw new Error('Проміжок між блоками має бути цілим числом відліків, більшим за 0.');
    }
    const samplingRateHz = this.normalizeOptionalNumber(settings.samplingRateHz);
    if (samplingRateHz !== undefined && !(Number.isFinite(samplingRateHz) && samplingRateHz > 0)) {
      throw new Error('Частота дискретизації має бути числом, більшим за 0.');
    }

    return {
      metrics: { accuracy, f1, rocAuc, ntps },
      queues: uniqueQueues,
      folds,
      hyperOptimizationMinutesPerPipeline,
      predictDataPercent,
      ...(windowSamples !== undefined ? { windowSamples } : {}),
      ...(windowGapSamples !== undefined ? { windowGapSamples } : {}),
      ...(samplingRateHz !== undefined ? { samplingRateHz } : {}),
    };
  }

  private normalizeOptionalNumber(value: number | null | undefined): number | undefined {
    return value === null || value === undefined ? undefined : Number(value);
  }

  /**
   * Every leaf (a node no other node names as its parent) must be a classification node, so
   * that every path of the graph ends with a classification. An empty graph has no leaves.
   */
  private validateLeafClassification(nodes: GraphNodeInput[]): void {
    if (!Array.isArray(nodes) || nodes.length === 0) return;

    const parentIds = new Set(
      nodes
        .map((node) => (typeof node.parentId === 'string' ? node.parentId.trim() : ''))
        .filter(Boolean)
    );
    const leavesWithoutClassification = nodes
      .filter((node) => !parentIds.has(node._id.trim()))
      .filter((node) => node.stage !== ClassificationStage.CLASSIFICATION)
      .map((node) => node._id.trim());

    if (leavesWithoutClassification.length > 0) {
      throw new Error(
        `Кожен листковий вузол графа має бути вузлом класифікації: ${leavesWithoutClassification.join(', ')}`
      );
    }
  }

  private validateStageOrder(nodes: GraphNodeInput[]): void {
    if (!Array.isArray(nodes) || nodes.length === 0) return;

    const stageOrder = new Map(CLASSIFICATION_STAGE_VALUES.map((stage, index) => [stage, index]));
    const nodeById = new Map<string, GraphNodeInput>();
    const parentIdByNodeId = new Map<string, string>();

    nodes.forEach((node) => {
      const nodeId = node._id.trim();
      if (!nodeId) {
        throw new Error('Graph node _id is required');
      }
      if (nodeById.has(nodeId)) {
        throw new Error(`Graph node _id must be unique: ${nodeId}`);
      }
      nodeById.set(nodeId, node);
    });

    nodes.forEach((node) => {
      const nodeId = node._id.trim();
      const stage = node.stage;
      const stageIndex = stageOrder.get(stage);
      if (stageIndex === undefined) {
        throw new Error(`Unsupported classification stage for node ${nodeId}`);
      }

      const parentIdRaw = typeof node.parentId === 'string' ? node.parentId.trim() : '';
      if (!parentIdRaw) return;

      if (parentIdRaw === nodeId) {
        throw new Error(`Вузол графа не може бути власним батьківським вузлом: ${nodeId}`);
      }

      const parent = nodeById.get(parentIdRaw);
      if (!parent) {
        throw new Error(`Parent node not found for ${nodeId}`);
      }

      const parentStageIndex = stageOrder.get(parent.stage);
      if (parentStageIndex === undefined) {
        throw new Error(`Unsupported parent stage for node ${nodeId}`);
      }

      if (parent.stage === ClassificationStage.CLASSIFICATION) {
        throw new Error(
          `Після етапу класифікації не може бути дочірніх вузлів: ${nodeId} має батьківський вузол класифікації ${parentIdRaw}.`
        );
      }

      if (stageIndex < parentStageIndex) {
        throw new Error('Етап дочірнього вузла не може бути раніший за етап батьківського вузла.');
      }

      parentIdByNodeId.set(nodeId, parentIdRaw);
    });

    // Every node has at most one parent, so a cycle shows up as a parent chain that
    // returns to a node already seen on the same walk.
    const acyclicNodeIds = new Set<string>();
    nodeById.forEach((_node, startId) => {
      const chain: string[] = [];
      const chainIds = new Set<string>();
      let currentId: string | undefined = startId;
      while (currentId && !acyclicNodeIds.has(currentId)) {
        if (chainIds.has(currentId)) {
          // Listed from parent to child: X → child of X → … → X.
          const cycle = [currentId, ...chain.slice(chain.indexOf(currentId)).reverse()];
          throw new Error(`Граф не може містити циклів: ${cycle.join(' → ')}`);
        }
        chain.push(currentId);
        chainIds.add(currentId);
        currentId = parentIdByNodeId.get(currentId);
      }
      chain.forEach((id) => acyclicNodeIds.add(id));
    });
  }

  private buildTechnologyIndex(technologies: Technology[]): TechnologyIndex {
    const byStage = new Map<ClassificationStage, Technology[]>();
    const byStageName = new Map<string, Technology>();
    const byStageAlias = new Map<string, Technology>();
    const byName = new Map<string, Technology>();
    const byAlias = new Map<string, Technology>();

    technologies.forEach((technology) => {
      const list = byStage.get(technology.stage) ?? [];
      list.push(technology);
      byStage.set(technology.stage, list);
      byStageName.set(`${technology.stage}:${technology.name}`, technology);
      this.getTechnologyAliases(technology).forEach((alias) => {
        const byStageKey = `${technology.stage}:${alias}`;
        if (!byStageAlias.has(byStageKey)) {
          byStageAlias.set(byStageKey, technology);
        }
        if (!byAlias.has(alias)) {
          byAlias.set(alias, technology);
        }
      });
      if (!byName.has(technology.name)) {
        byName.set(technology.name, technology);
      }
    });

    return { byStage, byStageName, byStageAlias, byName, byAlias };
  }

  private buildSettingsForTechnology(
    technology: Technology,
    inputSettings?: GraphNodeSetting[] | null
  ): GraphNodeSetting[] {
    const values = new Map<string, string>();
    (inputSettings ?? []).forEach((setting) => {
      const key = setting.key.trim();
      if (!key) return;
      const value = String(setting.value ?? '').trim();
      if (!value) return;
      values.set(key, value);
    });

    return technology.settings
      .map((setting) => {
        const value = values.get(setting.key);
        if (value === undefined) return null;
        return {
          key: setting.key,
          value,
        };
      })
      .filter((setting): setting is GraphNodeSetting => setting !== null);
  }

  private async ensureGraphNodeIntegrity(graph: GraphStructure): Promise<GraphStructure> {
    if (!graph.nodes || graph.nodes.length === 0) return graph;
    const requiresNormalization = graph.nodes.some((node) => {
      const nodeId = String(node._id);
      if (!Types.ObjectId.isValid(nodeId)) return true;
      if (!node.stage || !node.technology || !node.type) return true;
      if (node.parentId && !Types.ObjectId.isValid(String(node.parentId))) return true;
      return false;
    });
    if (!requiresNormalization) return graph;

    const technologies = await this.technologyManager.list();
    const { byName } = this.buildTechnologyIndex(technologies);

    const inputNodes: GraphNodeInput[] = graph.nodes.map((node) => {
      const label = node.label ?? '';
      const rawTechnology = node.technology ?? label;
      const technologyName = rawTechnology?.trim() ?? '';
      const resolvedStage =
        node.stage ?? byName.get(technologyName)?.stage ?? ClassificationStage.PREPROCESSING;
      return {
        _id: String(node._id),
        label,
        stage: resolvedStage,
        technology: technologyName,
        type: node.type ?? DEFAULT_NODE_TYPE,
        parentId: node.parentId ? String(node.parentId) : undefined,
        settings: node.settings ?? undefined,
      };
    });

    const normalizedNodes = await this.normalizeGraphNodes(inputNodes);
    const resolvedExperimentId =
      typeof graph.experimentId === 'string'
        ? new Types.ObjectId(graph.experimentId)
        : graph.experimentId;
    const updatedGraph: GraphStructure = {
      ...graph,
      experimentId: resolvedExperimentId,
      nodes: normalizedNodes,
      createdAt: graph.createdAt ?? new Date(),
    };

    await GraphStructureModel.updateOne(
      { experimentId: resolvedExperimentId },
      { $set: { nodes: normalizedNodes, createdAt: updatedGraph.createdAt } },
      { upsert: true }
    );

    return updatedGraph;
  }
}
