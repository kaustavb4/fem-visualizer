"""Checks the drawn-shape solver against textbook results. Run: python test_custom_shape.py"""
import numpy as np
from fem import _polygon_area, _triangle_area, solve_custom_shape

E, NU = 200e9, 0.3
BEAM = [[0, 0], [2, 0], [2, 0.5], [0, 0.5]]  # edges: 0 bottom, 1 right, 2 top, 3 left


def edge(i, **kw): return {'kind': 'edge', 'index': i, **kw}
def corner(i, **kw): return {'kind': 'corner', 'index': i, **kw}


def close(got, want, tol, what):
    assert abs(got - want) <= tol * abs(want), f'{what}: got {got:.4e}, expected {want:.4e}'


def test_cantilever():
    L, h, P = 2, 0.5, 1e4
    I = h ** 3 / 12
    theory = P * L ** 3 / (3 * E * I) + 1.2 * P * L / (E / 2.6 * h)
    for density in (8, 16, 36):
        r = solve_custom_shape(BEAM, mesh_density=density, supports=[edge(3, type='fixed')],
                               loads=[edge(1, fy=-P)])
        close(r['max_displacement'], theory, 0.03, f'tip deflection at density {density}')
    # Bending stress halfway along, away from the clamped corners
    top = [i for i, n in enumerate(r['nodes']) if abs(n[1] - h) < 1e-9 and abs(n[0] - 1) < 0.03]
    x = r['nodes'][top[0]][0]
    close(r['node_vm'][top[0]], P * (L - x) * h / 2 / I, 0.03, 'bending stress')


def test_uniform_tension_with_sliding_supports():
    r = solve_custom_shape(BEAM, supports=[edge(3, type='sliding'), edge(0, type='sliding')],
                           loads=[edge(1, fx=1e6)])
    close(min(r['node_vm']), 2e6, 1e-6, 'lowest stress')
    close(max(r['node_vm']), 2e6, 1e-6, 'highest stress')
    close(max(u[0] for u in r['displacements']), 2e6 / E * 2, 1e-6, 'stretch')


def test_slanted_sliding_edge_is_exact():
    a = np.radians(30)
    R = np.array([[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]])
    r = solve_custom_shape((np.array(BEAM) @ R.T).tolist(),
                           supports=[edge(3, type='sliding'), edge(0, type='sliding')],
                           loads=[edge(1, fx=1e6 * np.cos(a), fy=1e6 * np.sin(a))])
    close(max(r['node_vm']), 2e6, 1e-6, 'rotated tension')


def test_simply_supported():
    L, h, P = 2, 0.1, 1e3
    beam = [[0, 0], [L, 0], [L, h], [0, h]]
    r = solve_custom_shape(beam, mesh_density=40, supports=[corner(0, type='fixed'), corner(1, type='sliding')],
                           loads=[edge(2, fy=-P)])
    close(r['max_displacement'], 5 * P * L ** 3 / (384 * E * h ** 3 / 12), 0.03, 'midspan deflection')


def test_winding_does_not_matter():
    a = solve_custom_shape(BEAM, supports=[edge(3, type='fixed')], loads=[edge(1, fy=-1e4)])
    b = solve_custom_shape(BEAM[::-1], supports=[edge(3, type='fixed')], loads=[edge(1, fy=-1e4)])
    assert b['supports'][0]['nodes'], 'support found on a clockwise outline'
    assert a['max_displacement'] > 0 and b['max_displacement'] > 0


def test_mesh_fills_concave_shapes():
    for shape in ([[0, 0], [2, 0], [2, .6], [.6, .6], [.6, 2], [0, 2]],
                  [[0, 0], [2, 0], [2, 2], [1.4, 2], [1.4, .4], [.6, .4], [.6, 2], [0, 2]]):
        for density in (6, 16, 36):
            r = solve_custom_shape(shape, mesh_density=density, supports=[edge(0, type='fixed')],
                                   loads=[edge(2, fx=1e4)])
            n = np.array(r['nodes'])
            filled = sum(_triangle_area(*n[t]) for t in r['elements'])
            close(filled, abs(_polygon_area(np.array(shape))), 1e-6, f'meshed area at density {density}')


def test_loose_parts_are_refused():
    for supports in ([], [corner(0, type='fixed')], [edge(0, type='sliding')],
                     [corner(0, type='sliding'), corner(1, type='sliding')]):
        try:
            solve_custom_shape(BEAM, supports=supports, loads=[edge(1, fy=-1e4)])
        except ValueError:
            continue
        raise AssertionError(f'{supports} should not hold the part')


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            try:
                fn(); print('ok  ', name)
            except AssertionError as e:
                print('FAIL', name, '-', e)
