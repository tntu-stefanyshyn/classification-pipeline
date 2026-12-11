import type { FC } from 'react';
import { useI18n } from '../../i18n';

type MachineResources = {
  instanceType?: string | null;
  cpuModel?: string | null;
  cores?: number | null;
  gpuModel?: string | null;
  gpuCount?: number | null;
  memoryGb?: number | null;
  containerVcpus?: number | null;
  containerMemoryGb?: number | null;
};

const MachineInfoDetails: FC<{ machineInfo?: MachineResources | null }> = ({ machineInfo }) => {
  const { messages } = useI18n();
  const labels = messages.resultView;
  const memory = (value?: number | null) =>
    typeof value === 'number' && Number.isFinite(value)
      ? `${value} ${labels.memoryUnit}`
      : labels.noData;
  const gpu =
    machineInfo?.gpuCount === 0
      ? labels.noGpu
      : typeof machineInfo?.gpuCount === 'number' && machineInfo.gpuCount > 0
        ? `${machineInfo.gpuCount} × ${machineInfo.gpuModel || labels.noData}`
        : machineInfo?.gpuModel || labels.noData;
  const details = [
    [labels.instanceType, machineInfo?.instanceType || labels.noData],
    [
      labels.cpu,
      `${machineInfo?.cpuModel || labels.noData} (${machineInfo?.cores ?? labels.noData} ${labels.cores})`,
    ],
    [labels.gpu, gpu],
    [labels.ram, memory(machineInfo?.memoryGb)],
    [labels.containerVcpus, machineInfo?.containerVcpus ?? labels.noData],
    [labels.containerMemory, memory(machineInfo?.containerMemoryGb)],
  ];
  return (
    <>
      {details.map(([label, value]) => (
        <div className="result-meta-item" key={label}>
          <span className="muted small">{label}</span>
          <span>{value}</span>
        </div>
      ))}
    </>
  );
};

export default MachineInfoDetails;
