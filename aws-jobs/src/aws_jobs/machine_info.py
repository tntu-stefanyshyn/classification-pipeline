"""Best-effort metadata collected inside the computation executor.

cores/memoryGb describe the node visible through the OS (logical CPUs/GiB),
whereas containerVcpus/containerMemoryGb describe the ECS container allocation.
Unavailable observations are omitted rather than replaced by guessed values.
"""

import json
import math
import os
import platform
import subprocess
from pathlib import Path
from typing import Any, Dict, Optional
from urllib.request import ProxyHandler, Request, build_opener


_METADATA_TIMEOUT_SECONDS = 0.5


def _metadata(request: Request) -> bytes:
    # Link-local metadata must not travel through an HTTP(S)_PROXY.
    opener = build_opener(ProxyHandler({}))
    with opener.open(request, timeout=_METADATA_TIMEOUT_SECONDS) as response:
        return response.read(1024 * 1024)


def _instance_type() -> Optional[str]:
    try:
        token = _metadata(Request(
            'http://169.254.169.254/latest/api/token', method='PUT',
            headers={'X-aws-ec2-metadata-token-ttl-seconds': '60'},
        )).decode().strip()
        if not token:
            return None
        return _metadata(Request(
            'http://169.254.169.254/latest/meta-data/instance-type',
            headers={'X-aws-ec2-metadata-token': token},
        )).decode().strip() or None
    except (OSError, ValueError):
        # Fargate, disabled IMDS, or a container hop limit can make this unavailable.
        return None


def _positive(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
        return number if math.isfinite(number) and number > 0 else None
    except (TypeError, ValueError, OverflowError):
        return None


def _container_limits() -> Dict[str, Any]:
    uri = os.getenv('ECS_CONTAINER_METADATA_URI_V4')
    if not uri:
        return {}
    try:
        metadata = json.loads(_metadata(Request(uri)))
        limits = metadata.get('Limits') or {}
        # This is the current-container endpoint. Unlike /task (vCPUs), its CPU
        # value is CPU units: 1024 CPU units = 1 vCPU. Memory is MiB.
        # https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-metadata-endpoint-v4-response.html
        cpu = _positive(limits.get('CPU'))
        memory = _positive(limits.get('Memory'))
        result: Dict[str, Any] = {}
        if cpu is not None:
            result['containerVcpus'] = cpu / 1024
        if memory is not None:
            result['containerMemoryGb'] = memory / 1024
        return result
    except (OSError, ValueError, TypeError, AttributeError):
        return {}


def _read_proc(path: str) -> str:
    try:
        return Path(path).read_text(encoding='utf-8')
    except (OSError, ValueError):
        return ''


def collect_machine_info() -> Dict[str, Any]:
    info: Dict[str, Any] = {}
    uname = platform.uname()
    for key, value in (
        ('hostname', uname.node), ('platform', uname.system),
        ('arch', uname.machine), ('release', uname.release),
    ):
        if value:
            info[key] = value

    # os.cpu_count is node-wide; affinity/process_cpu_count and cgroup quotas
    # would instead describe the process/container and must not fill cores.
    cores = os.cpu_count()
    if cores is not None and cores > 0:
        info['cores'] = cores
    for line in _read_proc('/proc/cpuinfo').splitlines():
        key, separator, value = line.partition(':')
        if separator and key.strip().lower() in {'model name', 'hardware'} and value.strip():
            info['cpuModel'] = value.strip()
            break

    for line in _read_proc('/proc/meminfo').splitlines():
        if line.startswith('MemTotal:'):
            parts = line.split()
            memory_kib = _positive(parts[1]) if len(parts) >= 3 and parts[2] == 'kB' else None
            if memory_kib is not None:
                info['memoryGb'] = memory_kib / (1024 ** 2)
            break
    if 'memoryGb' not in info:
        try:
            pages = _positive(os.sysconf('SC_PHYS_PAGES'))
            page_size = _positive(os.sysconf('SC_PAGE_SIZE'))
            if pages is not None and page_size is not None:
                info['memoryGb'] = pages * page_size / (1024 ** 3)
        except (OSError, ValueError, AttributeError):
            pass

    instance_type = _instance_type()
    if instance_type:
        info['instanceType'] = instance_type
    info.update(_container_limits())

    try:
        result = subprocess.run(
            ['nvidia-smi', '--query-gpu=name', '--format=csv,noheader'],
            capture_output=True, text=True, check=True, timeout=1,
        )
        models = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        info['gpuCount'] = len(models)
        if models:
            info['gpuModel'] = ', '.join(dict.fromkeys(models))
    except (OSError, subprocess.SubprocessError):
        # A missing/unusable driver or tool is unknown; only successful empty
        # output establishes a zero count for GPUs visible to this executor.
        pass
    return info
