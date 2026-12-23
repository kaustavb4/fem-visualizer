"""Checks the ready-made models against hand formulas. Run: python test_models.py"""
import math
import time

from fem import run_crack_test, solve_custom_shape, solve_fem
from validation import run_validation

T = 0.1  # every model starts 100 mm thick


def close(got, want, tol, what):
    assert abs(got - want) <= tol * abs(want), f'{what}: got {got:.4e}, expected {want:.4e}'


def test_cantilever():
    r = solve_fem(24, 10, 2, 0.5, load=-1e4, thickness=T)
    close(r['max_von_mises'], 4.8e6, 0.05, 'peak stress')
    assert r['max_vm_node_idx'] in r['sharp'], 'peak at the wall corner is flagged'
    assert 0.128e-3 < r["max_displacement"] < 0.1343e-3
    close(r['reactions'][0]['fy'], 1e4, 1e-6, 'support force')
    close(r['reactions'][0]['moment'], 2e4, 1e-6, 'support moment')
    close(250e6 / r['max_von_mises'], 52, 0.02, 'safety factor')


def test_simply_supported():
    r = solve_fem(60, 20, 3, 0.5, load=-1e4, thickness=T, problem_type='simply_supported')
    close(r['max_von_mises'], 1.8e6, 0.04, 'peak stress')
    assert r['near_point_vm'] > r['max_von_mises'], 'the load point is left out and reported apart'
    for reaction in r['reactions']:
        close(reaction['fy'], 5e3, 1e-6, 'support force')


def test_fixed_ends():
    r = solve_fem(20, 8, 2, 0.5, load=-1e4, thickness=T, problem_type='fixed_fixed')
    close(r['max_von_mises'], 0.6e6, 0.05, 'peak stress')
    close(abs(r['reactions'][0]['moment']), 2.5e3, 0.02, 'end moment')
    assert r['max_vm_node_idx'] in r['sharp']


def test_plate_with_hole():
    d, w = 0.2, 1.0
    r = solve_fem(problem_type='plate_hole', width=w, height=w, load=1e5, thickness=T, hole_diameter=d)
    close(r['max_von_mises'], (2 + (1 - d / w) ** 3) / (1 - d / w) * 1e6, 0.06, 'stress at the hole')
    close(r['area'], w * w - math.pi * d ** 2 / 4, 0.001, 'area')


def test_fillet_gives_a_settled_peak():
    for model, load, width in (('l_bracket', -8e3, 1), ('t_beam', -2e4, 2)):
        rounded, sharp = ([solve_fem(problem_type=model, width=width, height=1, load=load, thickness=T, mesh_density=m, fillet=f)
                           for m in (16, 32)] for f in (0.05, 0))
        close(rounded[0]['max_von_mises'], rounded[1]['max_von_mises'], 0.02, f'{model} rounded corner')
        assert rounded[1]['max_vm_node_idx'] not in rounded[1]['sharp']
        assert sharp[1]['max_von_mises'] > 1.05 * sharp[0]['max_von_mises'] and sharp[1]['max_vm_node_idx'] in sharp[1]['sharp']
        close(sum(x['fy'] for x in rounded[0]['reactions']), -load, 1e-6, 'support force')


def test_peak_beside_a_support_is_flagged():
    r = solve_fem(problem_type='t_beam', width=1, height=1, load=-2e4, thickness=T, mesh_density=24, fillet=0.05)
    assert r['nodes'][r['max_vm_node_idx']][1] < 0.2 and r['peak_beside_point']


def test_shear():
    r = solve_fem(24, 10, 2, 0.5, load=-1e4, thickness=T)
    shear = max(abs(s[2]) for i, s in enumerate(r['node_stress']) if i not in r['near_point'] and 0.5 < r['nodes'][i][0] < 1.5)
    close(shear, 1.5 * 1e4 / (0.5 * T), 0.05, 'peak shear along the beam')


def test_degrees_of_freedom():
    drawn = solve_custom_shape([[0, 0], [2, 0], [2, .5], [0, .5]], supports=[{'kind': 'edge', 'index': 3, 'type': 'fixed'}],
                               loads=[{'kind': 'edge', 'index': 1, 'fy': -1e4}])
    for r in (drawn, solve_fem(), solve_fem(problem_type='plate_hole', width=1, height=1)):
        assert r['dofs'] == 2 * r['node_count']


def test_failure_test():
    model = dict(nx=16, ny=8, width=2, height=0.5, E=200e9, nu=0.3, load=-1e6, thickness=T, density=7850,
                 self_weight=False, problem_type='cantilever', load_type='point')
    r = run_crack_test(notch=8, yield_strength=250e6, **model)
    sizes = [len(s['failed']) for s in r['steps']]
    assert sizes[0] == 1 and sizes == sorted(sizes) and r['broke_at'] is not None
    r = run_crack_test(notch=8, yield_strength=250e6, **{**model, 'load': -1e3})
    assert r['broke_at'] is None and len(r['steps'][-1]['failed']) == 1


def test_no_load():
    r = solve_fem(load=0)
    assert r['max_von_mises'] == 0 and r['max_displacement'] == 0 and r['max_vm_node_idx'] == -1


def test_validation_cases():
    for case in run_validation()['cases']:
        assert abs(case['error']) < 4, f"{case['name']}, {case['quantity']}: {case['error']:.1f}%"


def test_speed():
    solve_fem()
    for n, limit in (((16, 8), 0.2), ((80, 40), 1.5)):
        start = time.perf_counter()
        solve_fem(*n)
        assert time.perf_counter() - start < limit, f'{n} mesh is slow'


if __name__ == '__main__':
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            try:
                fn(); print('ok  ', name)
            except AssertionError as e:
                failed += 1
                print('FAIL', name, '-', e)
    raise SystemExit(failed > 0)
