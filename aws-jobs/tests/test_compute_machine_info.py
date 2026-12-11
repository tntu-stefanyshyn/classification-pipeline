import io
import json
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, call, patch

from module_loader import _load_module, load_compute_handler, load_graphql_wrapper


class MachineInfoTests(unittest.TestCase):
    def setUp(self):
        self.module = _load_module('test_machine_info', 'src/aws_jobs/machine_info.py')

    def collect(self, gpu_output='', metadata=None, cpu_count=64):
        module = self.module
        files = {
            '/proc/cpuinfo': 'processor : 0\nmodel name : AMD EPYC 7R32\n',
            '/proc/meminfo': 'MemTotal:       134217728 kB\n',
        }
        def read_text(path, **_kwargs):
            if str(path) not in files:
                raise FileNotFoundError(str(path))
            return files[str(path)]
        with patch.dict(module.os.environ, {}, clear=True), patch.object(
            module.platform, 'uname', return_value=SimpleNamespace(
                node='executor-1', system='Linux', machine='x86_64', release='6.1')
        ), patch.object(module.os, 'cpu_count', return_value=cpu_count), patch.object(
            module.Path, 'read_text', read_text
        ), patch.object(module.os, 'sysconf', side_effect=OSError), patch.object(
            module, '_instance_type', return_value=None
        ), patch.object(module, '_container_limits', return_value=metadata or {}), patch.object(
            module.subprocess, 'run', side_effect=gpu_output if isinstance(gpu_output, Exception)
            else None, return_value=SimpleNamespace(stdout=gpu_output, returncode=0)
        ):
            return module.collect_machine_info()

    def test_host_capacity_stays_separate_from_container_allocation(self):
        self.assertEqual(self.collect('NVIDIA A10G\nNVIDIA A10G\n', {
            'containerVcpus': 2.0, 'containerMemoryGb': 4.0,
        }), {
            'hostname': 'executor-1', 'platform': 'Linux', 'arch': 'x86_64',
            'release': '6.1', 'cpuModel': 'AMD EPYC 7R32', 'cores': 64,
            'memoryGb': 128.0, 'gpuCount': 2, 'gpuModel': 'NVIDIA A10G',
            'containerVcpus': 2.0, 'containerMemoryGb': 4.0,
        })

    def test_gpu_query_zero_is_known_but_missing_or_failed_tool_is_unknown(self):
        self.assertEqual(self.collect('')['gpuCount'], 0)
        for failure in (FileNotFoundError(), subprocess.TimeoutExpired('nvidia-smi', 1),
                        subprocess.CalledProcessError(1, 'nvidia-smi')):
            with self.subTest(failure=type(failure).__name__):
                info = self.collect(failure)
                self.assertNotIn('gpuCount', info)
                self.assertNotIn('gpuModel', info)

    def test_missing_host_capacity_does_not_use_container_capacity(self):
        module = self.module
        with patch.object(module.Path, 'read_text', side_effect=OSError), patch.object(
            module.os, 'sysconf', side_effect=OSError
        ), patch.object(module.os, 'cpu_count', return_value=None), patch.object(
            module, '_instance_type', return_value=None
        ), patch.object(module, '_container_limits', return_value={
            'containerVcpus': 2.0, 'containerMemoryGb': 4.0,
        }), patch.object(module.subprocess, 'run', side_effect=FileNotFoundError):
            info = module.collect_machine_info()
        self.assertNotIn('cores', info)
        self.assertNotIn('memoryGb', info)
        self.assertNotIn('instanceType', info)
        self.assertNotIn('cpuModel', info)
        self.assertEqual(info['containerVcpus'], 2.0)

    def test_imdsv2_uses_token_no_proxy_and_bounded_timeout(self):
        module = self.module
        opener = MagicMock()
        opener.open.return_value.__enter__.return_value.read.side_effect = [
            b'token-123', b'g5.4xlarge',
        ]
        with patch.object(module, 'build_opener', return_value=opener), patch.object(
            module, 'ProxyHandler'
        ) as proxy:
            self.assertEqual(module._instance_type(), 'g5.4xlarge')
        proxy.assert_has_calls([call({}), call({})])
        requests = opener.open.call_args_list
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[0].args[0].get_method(), 'PUT')
        self.assertEqual(requests[0].args[0].full_url, 'http://169.254.169.254/latest/api/token')
        self.assertEqual(requests[1].args[0].full_url,
                         'http://169.254.169.254/latest/meta-data/instance-type')
        self.assertEqual(dict(requests[1].args[0].header_items())['X-aws-ec2-metadata-token'],
                         'token-123')
        for request in requests:
            self.assertGreater(request.kwargs['timeout'], 0)
            self.assertLessEqual(request.kwargs['timeout'], 1)

    def test_unavailable_imds_is_unknown_without_imdsv1_fallback(self):
        opener = MagicMock()
        opener.open.side_effect = TimeoutError()
        with patch.object(self.module, 'build_opener', return_value=opener):
            self.assertIsNone(self.module._instance_type())
        self.assertEqual(opener.open.call_count, 1)

    def test_current_container_limits_cpu_units_and_memory_mib(self):
        module = self.module
        opener = MagicMock()
        opener.open.return_value.__enter__.return_value.read.return_value = json.dumps({
            'DockerId': 'container-1', 'Limits': {'CPU': 2048, 'Memory': 4096},
        }).encode()
        with patch.dict(module.os.environ, {'ECS_CONTAINER_METADATA_URI_V4':
            'http://169.254.170.2/v4/container-1'}, clear=True), patch.object(
            module, 'build_opener', return_value=opener
        ):
            self.assertEqual(module._container_limits(), {
                'containerVcpus': 2.0, 'containerMemoryGb': 4.0,
            })
        self.assertEqual(opener.open.call_args.args[0].full_url,
                         'http://169.254.170.2/v4/container-1')

    def test_invalid_or_unlimited_container_values_are_omitted(self):
        module = self.module
        for limits in ({'CPU': 0, 'Memory': 0}, {'CPU': 'oops', 'Memory': -1},
                       {'CPU': float('inf'), 'Memory': True}, None):
            opener = MagicMock()
            opener.open.return_value.__enter__.return_value.read.return_value = json.dumps({
                'Limits': limits,
            }).encode()
            with self.subTest(limits=limits), patch.dict(module.os.environ, {
                'ECS_CONTAINER_METADATA_URI_V4': 'http://169.254.170.2/v4/id',
            }, clear=True), patch.object(module, 'build_opener', return_value=opener):
                self.assertEqual(module._container_limits(), {})


class ExecutorMetadataReportingTests(unittest.TestCase):
    def run_main(self, cloud_env=False, queue='cloud', compute_error=None, report_ok=True,
                 report_error=None):
        module = load_compute_handler()
        events = []
        payload = {'pipelineId': 'pipe-1', 'executionId': '7', 'queue': queue,
                   'backend_token': 'svc-token'}
        info = {'hostname': 'executor', 'cores': 64, 'containerVcpus': 2.0}
        def request(url, query, variables, token):
            events.append(('report', url, query, variables, token))
            if report_error:
                raise report_error
            return {'updatePipelineMachineInfo': report_ok}
        def compute(_payload):
            events.append(('compute',))
            if compute_error:
                raise compute_error
            return {'sampleCount': 10}
        environment = {'COMPUTE_BACKEND_URL': 'http://backend/graphql'}
        if cloud_env:
            environment['AWS_BATCH_JOB_ID'] = 'job-1'
        with patch.dict(module.os.environ, environment, clear=True), patch.object(
            module, '_load_payload', return_value=payload
        ), patch.object(module, 'collect_machine_info', return_value=info, create=True), patch.object(
            module, 'graphqlRequest', side_effect=request
        ), patch.object(module, 'run_compute', side_effect=compute), patch.object(
            module, 'completePipeline', side_effect=lambda **kwargs: events.append(('complete', kwargs))
        ), patch.object(module, '_emit'), patch('sys.stdout', new_callable=io.StringIO):
            try:
                module.main()
                error = None
            except Exception as exc:
                error = exc
        return events, error

    def test_cloud_reports_executor_before_compute_and_repeats_it_at_completion(self):
        for cloud_env, queue in ((False, 'cloud'), (True, 'local')):
            with self.subTest(cloud_env=cloud_env, queue=queue):
                events, error = self.run_main(cloud_env=cloud_env, queue=queue)
                self.assertIsNone(error)
                self.assertEqual([event[0] for event in events], ['report', 'compute', 'complete'])
                report = events[0]
                self.assertIn('UpdatePipelineMachineInfoInput!', report[2])
                self.assertEqual(report[1], 'http://backend/graphql')
                self.assertEqual(report[3], {'input': {'pipelineId': 'pipe-1', 'executionId': '7',
                    'machineInfo': {'hostname': 'executor', 'cores': 64, 'containerVcpus': 2.0}}})
                self.assertEqual(report[4], 'svc-token')
                self.assertEqual(events[-1][1]['machineInfo'], report[3]['input']['machineInfo'])

    def test_local_execution_keeps_existing_completion_payload(self):
        events, error = self.run_main(queue='local')
        self.assertIsNone(error)
        self.assertEqual([event[0] for event in events], ['compute', 'complete'])
        self.assertNotIn('machineInfo', events[-1][1])

    def test_failed_computation_still_has_initial_executor_metadata(self):
        events, error = self.run_main(compute_error=RuntimeError('failed computation'))
        self.assertEqual(str(error), 'failed computation')
        self.assertEqual([event[0] for event in events], ['report', 'compute'])

    def test_rejected_metadata_report_stops_computation(self):
        events, error = self.run_main(report_ok=False)
        self.assertIsInstance(error, RuntimeError)
        self.assertEqual([event[0] for event in events], ['report'])

    def test_metadata_transport_error_is_surfaced_before_compute(self):
        events, error = self.run_main(report_error=ValueError('backend unavailable'))
        self.assertEqual(str(error), 'backend unavailable')
        self.assertEqual([event[0] for event in events], ['report'])

    def test_completion_wrapper_includes_optional_machine_metadata(self):
        module = load_graphql_wrapper('src/aws_jobs/graphql/completePipeline.py',
                                     'test_complete_with_machine_info')
        with patch.object(module, 'graphqlRequest', return_value={'completePipeline': True}) as request, patch(
            'sys.stdout', new_callable=io.StringIO
        ):
            module.completePipeline('http://backend/graphql', 'pipe-1', {'sampleCount': 10}, '7',
                                    machineInfo={'hostname': 'executor', 'gpuCount': 0})
        self.assertEqual(request.call_args.args[2]['input']['machineInfo'],
                         {'hostname': 'executor', 'gpuCount': 0})


if __name__ == '__main__':
    unittest.main()
