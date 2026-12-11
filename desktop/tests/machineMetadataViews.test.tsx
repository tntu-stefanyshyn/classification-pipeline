import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { localeService } from '../src/i18n';
import { loadFreshModule, stubResolvedModule } from './testUtils';

const viewPath =
  '../src/components/experiments/ComputationCard/components/ResultModal/components/ResultView/ResultView';

const renderMachine = (t: TestContext, machineInfo: unknown, locale: 'uk' | 'en' = 'uk') => {
  const compiledFile = path.resolve(__dirname, `${viewPath}.js`);
  stubResolvedModule(t, compiledFile, './components', { HistoryTable: () => null });
  stubResolvedModule(t, compiledFile, '../../../../../../ui/DataTable', { DataTable: () => null });
  const previousLocale = localeService.getLocale();
  localeService.setLocale(locale);
  t.after(() => localeService.setLocale(previousLocale));
  const { default: ResultView } = loadFreshModule<any>(path.resolve(__dirname, viewPath));
  return renderToStaticMarkup(
    React.createElement(ResultView, {
      pipeline: {
        history: [{ createdAt: '2026-01-01', message: 'done' }],
        pathNodes: [],
        status: 'completed',
        queue: 'cloud',
        machineInfo,
      },
    })
  );
};

const assertDetail = (html: string, label: string, value: string) => {
  assert.ok(html.includes(`>${label}</span><span>${value}</span>`), `${label}: ${value}`);
};

test('ResultView distinguishes EC2 type, logical host CPUs, and container limits', (t) => {
  const html = renderMachine(t, {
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
  assertDetail(html, 'RAM хоста', '15.5 ГіБ');
  assertDetail(html, 'vCPU контейнера', '2');
  assertDetail(html, 'RAM контейнера', '3.5 ГіБ');
  assertDetail(html, 'GPU', 'GPU відсутній');
});

test('ResultView preserves a known GPU count when its model is unavailable', (t) => {
  const html = renderMachine(t, { gpuCount: 2 });
  assertDetail(html, 'GPU', '2 × Немає даних');
});

test('ResultView supports old metadata and does not turn missing GPU data into zero', (t) => {
  const html = renderMachine(t, { cpuModel: 'legacy CPU', cores: 4, gpuModel: 'NVIDIA T4' });
  assertDetail(html, 'GPU', 'NVIDIA T4');
  assertDetail(html, 'Тип інстансу EC2', 'Немає даних');
  assertDetail(html, 'RAM контейнера', 'Немає даних');
  const missingHtml = renderMachine(t, undefined);
  assertDetail(missingHtml, 'GPU', 'Немає даних');
  assert.ok(!missingHtml.includes('GPU відсутній'));
});

test('ResultView labels host and container resources in English', (t) => {
  const html = renderMachine(
    t,
    { instanceType: 'g4dn.xlarge', cores: 4, memoryGb: 16, gpuCount: 1 },
    'en'
  );
  assertDetail(html, 'EC2 instance type', 'g4dn.xlarge');
  assertDetail(html, 'Host CPU', 'No data available (4 logical CPUs)');
  assertDetail(html, 'Host RAM', '16 GiB');
  assertDetail(html, 'GPU', '1 × No data available');
  assertDetail(html, 'Container vCPUs', 'No data available');
});
