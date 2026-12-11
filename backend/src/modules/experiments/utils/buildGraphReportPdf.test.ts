import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import puppeteer from 'puppeteer';
import { stub } from '../../../test/testUtils';
import { buildGraphReportPdf } from './buildGraphReportPdf';

const renderEnvironment = async (t: TestContext, machineInfo: unknown) => {
  let html = '';
  stub(t, puppeteer as unknown as Record<string, unknown>, 'launch', async () => ({
    newPage: async () => ({
      setContent: async (content: string) => {
        html = content;
      },
      pdf: async () => new Uint8Array(Buffer.from('pdf')),
    }),
    close: async () => undefined,
  }));
  await buildGraphReportPdf({
    experimentId: 'exp',
    experimentName: 'Metadata',
    nodes: [],
    graph: { settings: { queues: ['cloud'] } },
    pipelines: [{ _id: 'run', queue: 'cloud', pathNodeIds: [], machineInfo }],
  } as Parameters<typeof buildGraphReportPdf>[0]);
  return html;
};

const assertDetail = (html: string, label: string, value: string) => {
  assert.ok(
    html.includes(`>${label}</div><div class="value">${value}</div>`),
    `${label}: ${value}`
  );
};

test('PDF shows EC2 and container resources separately from the logical host resources', async (t) => {
  const html = await renderEnvironment(t, {
    instanceType: 'c6i.2xlarge',
    cpuModel: 'Intel',
    cores: 8,
    memoryGb: 15.5,
    gpuCount: 0,
    containerVcpus: 2,
    containerMemoryGb: 3.5,
  });
  assertDetail(html, 'Тип інстансу EC2', 'c6i.2xlarge');
  assertDetail(html, 'CPU хоста', 'Intel (8 логічних CPU)');
  assertDetail(html, 'RAM хоста', '15.50 ГіБ');
  assertDetail(html, 'vCPU контейнера', '2');
  assertDetail(html, 'RAM контейнера', '3.50 ГіБ');
  assertDetail(html, 'GPU', 'GPU відсутній');
});

test('PDF retains the GPU count without a model and escapes the EC2 type', async (t) => {
  const html = await renderEnvironment(t, { gpuCount: 2, instanceType: '<unknown>' });
  assertDetail(html, 'GPU', '2 × Немає даних');
  assertDetail(html, 'Тип інстансу EC2', '&lt;unknown&gt;');
});

test('PDF keeps legacy machine records compatible and absent GPU metadata unknown', async (t) => {
  const html = await renderEnvironment(t, { hostname: 'legacy' });
  assertDetail(html, 'GPU', 'Немає даних');
  assertDetail(html, 'Тип інстансу EC2', 'Немає даних');
  assertDetail(html, 'vCPU контейнера', 'Немає даних');
  assert.ok(!html.includes('GPU відсутній'));
});
