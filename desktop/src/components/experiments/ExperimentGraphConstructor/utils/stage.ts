import type { ClassificationStage } from '../graphql';
import { classificationStages, getStageLabels } from '../constants/stages';
import { getMessages, localeService } from '../../../../i18n';

export const getStageLabel = (stage?: ClassificationStage | null) =>
  stage && getStageLabels()[stage]
    ? getStageLabels()[stage]
    : getMessages(localeService.getLocale()).graph.stageNotSpecified;

export const isClassificationStage = (value: string): value is ClassificationStage =>
  classificationStages.some((stage) => stage === value);

/**
 * Stages a node can take under the given parent: the parent's own stage and every later one.
 * Without a parent every stage is allowed.
 */
export const getAllowedStages = (parentStage?: ClassificationStage | null) => {
  if (!parentStage) return classificationStages;
  const stageIndex = classificationStages.indexOf(parentStage);
  if (stageIndex < 0) return classificationStages;
  return classificationStages.slice(stageIndex);
};
