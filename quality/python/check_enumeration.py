"""Counts the selection problems of the existing optimization tests and checks every answer.

Runs two tests of aws-jobs/tests/test_optimization_selection.py unchanged, records each problem
they pass to ``select_configuration`` and compares the answer with an enumeration made here.
Prints one JSON object. Usage: python3 quality/python/check_enumeration.py
"""

import io
import itertools
import json
import sys
import unittest
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parents[2] / "aws-jobs" / "tests"
sys.path.insert(0, str(TESTS_DIR))

import test_optimization_selection as selection_tests  # noqa: E402


def best_binary_vector(scores):
    """Minimum over all 2^m binary vectors that select exactly one configuration."""
    return min(
        sum(score * chosen for score, chosen in zip(scores, vector))
        for vector in itertools.product((0, 1), repeat=len(scores))
        if sum(vector) == 1
    )


CHECKS = {
    # Up to 8 configurations, so every binary vector can be listed.
    "full_enumeration": ("test_result_matches_mathematical_formulation", best_binary_vector),
    # Up to 40 configurations: 2^m vectors are too many, but only m of them are admissible.
    "all_configurations": ("test_optimal_value_equals_previous_implementation", min),
}


def run_check(test_name, enumerate_best):
    problems = []
    load_module = selection_tests.load_configuration_selection

    def load_recording_module():
        module = load_module()
        select = module.select_configuration

        def recording_select(scores, *args, **kwargs):
            result = select(scores, *args, **kwargs)
            problems.append((list(scores), result))
            return result

        module.select_configuration = recording_select
        return module

    selection_tests.load_configuration_selection = load_recording_module
    try:
        outcome = unittest.TextTestRunner(stream=io.StringIO()).run(
            selection_tests.SelectionProblemTests(test_name)
        )
    finally:
        selection_tests.load_configuration_selection = load_module

    matched = sum(
        result.objective_value == enumerate_best(scores)
        and scores[result.selected_index] == result.objective_value
        for scores, result in problems
    )
    sizes = [len(scores) for scores, _ in problems]
    return {
        "test": test_name,
        "testPassed": outcome.wasSuccessful() and not outcome.skipped,
        "problems": len(problems),
        "matched": matched,
        "minConfigurations": min(sizes, default=0),
        "maxConfigurations": max(sizes, default=0),
    }


if __name__ == "__main__":
    print(json.dumps({name: run_check(*check) for name, check in CHECKS.items()}))
