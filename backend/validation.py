"""Benchmark cases with known answers, solved fresh by the same code as the app.

Run on its own to print the table: python validation.py
"""
import numpy as np

from fem import solve_custom_shape, solve_fem

E, NU, T = 200e9, 0.3, 0.1
G = E / (2 * (1 + NU))
BOX = lambda w, h: [[0, 0], [w, 0], [w, h], [0, h]]  # edges: bottom, right, top, left


def _edge(i, **kw):
    return {'kind': 'edge', 'index': i, **kw}


def _at(result, x, y, values):
    """Value at the node closest to a point."""
    nodes = np.array(result['nodes'])
    return float(np.array(values)[np.argmin(np.hypot(*(nodes - (x, y)).T))])


def _case(name, quantity, unit, expected, got, source, note=''):
    return {'name': name, 'quantity': quantity, 'unit': unit, 'expected': float(expected), 'got': float(got),
            'error': 100 * (got - expected) / expected, 'source': source, 'note': note}


def run_validation() -> dict:
    cases = []
    P = 10_000.0

    L, h = 2.0, 0.5
    I, A = T * h ** 3 / 12, T * h
    tip = P * L ** 3 / (3 * E * I) + 1.2 * P * L / (G * A)
    r = solve_fem(nx=24, ny=10, width=L, height=h, load=-P, thickness=T)
    sx = [s[0] for s in r['node_stress']]
    cases += [
        _case('Cantilever, end load', 'Tip displacement', 'm', tip, r['max_displacement'],
              'PL³/3EI + 1.2PL/GA', '24 × 10 mesh'),
        _case('Cantilever, end load', 'Bending stress at mid-length', 'Pa', P * L / 2 * h / 2 / I,
              abs(_at(r, L / 2, h, sx)), 'M·c/I', '24 × 10 mesh'),
        _case('Cantilever, end load', 'Peak stress at the wall', 'Pa', P * L * h / 2 / I, r['max_von_mises'],
              'M·c/I', '24 × 10 mesh. The wall corner is a sharp point, so this one keeps rising with a finer mesh'),
        _case('Cantilever, end load', 'Support moment', 'N·m', P * L, abs(r['reactions'][0]['moment']), 'P·L'),
    ]

    L3 = 3.0
    sag = P * L3 ** 3 / (48 * E * I) + 1.2 * P * L3 / (4 * G * A)
    r = solve_fem(nx=60, ny=20, width=L3, height=h, load=-P, problem_type='simply_supported', thickness=T)
    drop = [-u[1] for u in r['displacements']]
    # A point support presses into the part, which beam theory leaves out
    dent = (_at(r, 0, h / 2, drop) + _at(r, L3, h / 2, drop)) / 2
    # Timoshenko and Goodier: a point load on a deep beam lowers the stress opposite it
    bend = P * L3 / 4 * h / 2 / I - 0.133 * P / (T * h / 2)
    cases += [
        _case('Simply supported beam, center load', 'Sag at the center, relative to the ends', 'm', sag, _at(r, L3 / 2, h / 2, drop) - dent,
              'PL³/48EI + 1.2PL/4GA',
              f'60 × 20 mesh. The ends also drop {dent * 1e6:.1f} µm as the point supports press in. The app\'s displacement includes that, so it reads higher'),
        _case('Simply supported beam, center load', 'Stress under the load, bottom face', 'Pa', bend,
              abs(_at(r, L3 / 2, 0, [s[0] for s in r['node_stress']])), 'M·c/I − 0.133P/(t·h/2)',
              '60 × 20 mesh. The second term is the deep-beam correction from Timoshenko and Goodier'),
        _case('Simply supported beam, center load', 'Peak stress against the simple beam formula', 'Pa', P * L3 / 4 * h / 2 / I,
              r['max_von_mises'], 'M·c/I',
              '60 × 20 mesh. This formula is for slender beams and reads about 3% high for one this deep, so the gap never closes fully'),
    ]

    r = solve_fem(nx=20, ny=8, width=L, height=h, load=-P, problem_type='fixed_fixed', thickness=T)
    cases.append(_case('Beam fixed at both ends, center load', 'End moment', 'N·m', P * L / 8,
                       abs(r['reactions'][0]['moment']), 'P·L/8',
                       'Thin-beam formula; this beam is deep, so a small difference is expected'))

    pull = 1e6 * A
    r = solve_custom_shape(BOX(L, h), E=E, nu=NU, thickness=T, loads=[_edge(1, fx=pull)],
                           supports=[_edge(3, type='sliding'), _edge(0, type='sliding')])
    cases += [
        _case('Bar in tension', 'Stretch', 'm', 1e6 / E * L, max(u[0] for u in r['displacements']), 'σL/E'),
        _case('Bar in tension', 'Stress', 'Pa', 1e6, r['max_von_mises'], 'P/A'),
    ]

    for d in (0.1, 0.3):
        W = 1.0
        r = solve_custom_shape(BOX(3 * W, W), E=E, nu=NU, thickness=T, mesh_density=36, holes=[[1.5 * W, W / 2, d / 2]],
                               supports=[_edge(3, type='sliding'), _edge(0, type='sliding')], loads=[_edge(1, fx=1e6 * W * T)])
        rim = [s[0] for n, s in zip(r['nodes'], r['node_stress'])
               if abs(np.hypot(n[0] - 1.5 * W, n[1] - W / 2) - d / 2) < 1e-6]
        ktg = (2 + (1 - d / W) ** 3) / (1 - d / W)
        cases.append(_case(f'Long plate with a hole, d/W = {d}', 'Stress concentration Kt (gross)', '', ktg,
                           max(rim) / 1e6, '(2 + (1 − d/W)³)/(1 − d/W)', 'Heywood’s fit, itself good to about 2%'))

    table = []
    for nx, ny in ((8, 4), (16, 8), (32, 16), (64, 32)):
        r = solve_fem(nx=nx, ny=ny, width=L, height=h, load=-P, thickness=T)
        table.append({'mesh': f'{nx} × {ny}', 'dofs': r['dofs'], 'tip': r['max_displacement'],
                      'mid': abs(_at(r, L / 2, h, [s[0] for s in r['node_stress']])), 'corner': r['max_von_mises']})
    return {'cases': cases, 'convergence': {
        'rows': table, 'tip': tip, 'mid': P * L / 2 * h / 2 / I, 'corner': P * L * h / 2 / I}}


if __name__ == '__main__':
    out = run_validation()
    for c in out['cases']:
        print(f"{c['name']:42} {c['quantity']:36} {c['expected']:12.5g} {c['got']:12.5g} {c['error']:+6.2f}%")
    for row in out['convergence']['rows']:
        print(row)
