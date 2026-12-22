"""Checks the drawn-shape solver against textbook results. Run: python test_custom_shape.py"""
import numpy as np
from fem import _polygon_area, _triangle_area, solve_custom_shape, solve_fem, solve_fem_crack_step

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


def total(r, axis): return sum(x[axis] for x in r['reactions'])


def test_hole_concentrates_stress():
    # Kirsch: stress beside a small hole in a wide pulled plate is 3 times the average
    plate, S = [[0, 0], [2, 0], [2, 2], [0, 2]], 1e6
    r = solve_custom_shape(plate, holes=[[1, 1, 0.08]], supports=[edge(3, type='sliding'), edge(0, type='sliding')],
                           loads=[edge(1, fx=S * 2)])
    close(r['max_von_mises'], 3 * S, 0.05, 'stress at hole')


def test_meshes_with_holes_have_no_gaps():
    rng = np.random.default_rng(1)
    solved = 0
    for _ in range(60):
        holes = [[rng.uniform(.1, 1.9), rng.uniform(.1, .9), rng.uniform(.02, .25)] for _ in range(rng.integers(1, 4))]
        try:
            r = solve_custom_shape([[0, 0], [2, 0], [2, 1], [0, 1]], mesh_density=int(rng.integers(6, 36)), holes=holes,
                                   supports=[edge(3, type='fixed')], loads=[{'kind': 'hole', 'index': 0, 'fy': -1e4}])
        except ValueError as e:
            assert 'too close' in str(e), e
            continue
        solved += 1
        # Rims are polygons, so slightly less than the full circle is removed
        close(r['area'], 2 - sum(np.pi * h[2] ** 2 for h in holes), 0.004, f'area with {holes}')
        close(total(r, 'fy'), 1e4, 1e-6, 'support force')
    assert solved > 15, f'only {solved} layouts solved'


def test_pin_and_pressure():
    pin = {'kind': 'hole', 'index': 0, 'type': 'sliding'}
    beam = dict(holes=[[0.25, 0.25, 0.1]], loads=[{'kind': 'edge', 'index': 2, 'push': 1e4}])
    try:
        solve_custom_shape(BEAM, supports=[pin], **beam)
    except ValueError as e:
        assert 'spin' in str(e)
    else:
        raise AssertionError('one pin should not hold a part')
    r = solve_custom_shape(BEAM, supports=[pin, corner(1, type='sliding')], **beam)
    # Load centered at x = 1, pin at 0.25, roller at 2
    close(r['reactions'][1]['fy'], 1e4 * 0.75 / 1.75, 1e-3, 'roller force')
    close(total(r, 'fy'), 1e4, 1e-6, 'total support force')
    assert abs(r['reactions'][0]['moment']) < 1, 'a pin carries no moment'


def test_thickness_weight_and_reactions():
    weight = 2 * 0.5 * 0.1 * 7850 * 9.81
    a = solve_custom_shape(BEAM, thickness=0.1, density=7850, self_weight=True, supports=[edge(3, type='fixed')])
    b = solve_fem(thickness=0.1, density=7850, self_weight=True, load=-1e4)
    c = solve_fem_crack_step(thickness=0.1, density=7850, self_weight=True, load=-1e4, excluded_elements=[])
    close(total(a, 'fy'), weight, 1e-6, 'drawn part weight')
    close(a['reactions'][0]['moment'], weight * 1, 1e-3, 'moment from weight')
    for r in (b, c):
        close(total(r, 'fy'), weight + 1e4, 1e-6, 'model weight and load')
    close(b['reactions'][0]['moment'], weight * 1 + 1e4 * 2, 1e-3, 'model moment')
    thin, thick = solve_fem(thickness=0.1), solve_fem(thickness=1)
    close(thin['max_von_mises'], 10 * thick['max_von_mises'], 1e-6, 'thickness scaling')


if __name__ == '__main__':
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            try:
                fn(); print('ok  ', name)
            except AssertionError as e:
                print('FAIL', name, '-', e)
