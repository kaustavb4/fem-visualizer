import warnings

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import splu, spsolve
from scipy.spatial import Delaunay, QhullError


GRAVITY = 9.81


def create_mesh(nx: int, ny: int, width: float, height: float):
    xs = np.linspace(0, width, nx + 1)
    ys = np.linspace(0, height, ny + 1)
    nodes = np.array([[xs[i], ys[j]] for j in range(ny + 1) for i in range(nx + 1)], dtype=float)
    elements = []
    for j in range(ny):
        for i in range(nx):
            n1 = j * (nx + 1) + i
            n2 = j * (nx + 1) + i + 1
            n3 = (j + 1) * (nx + 1) + i + 1
            n4 = (j + 1) * (nx + 1) + i
            elements.append([n1, n2, n3, n4])
    return nodes, np.array(elements, dtype=int)


def _B_detJ(nodes_e: np.ndarray, xi: float, eta: float):
    dN_dxi = np.array([
        [-(1 - eta) / 4,  (1 - eta) / 4,  (1 + eta) / 4, -(1 + eta) / 4],
        [-(1 - xi)  / 4, -(1 + xi)  / 4,  (1 + xi)  / 4,  (1 - xi)  / 4],
    ])
    J = dN_dxi @ nodes_e
    detJ = float(np.linalg.det(J))
    dN_dxy = np.linalg.solve(J, dN_dxi)
    B = np.zeros((3, 8))
    for k in range(4):
        B[0, 2 * k]     = dN_dxy[0, k]
        B[1, 2 * k + 1] = dN_dxy[1, k]
        B[2, 2 * k]     = dN_dxy[1, k]
        B[2 , 2 * k + 1] = dN_dxy[0, k]
    return B, detJ


def _D(E: float, nu: float) -> np.ndarray:
    return E / (1 - nu ** 2) * np.array([
        [1,  nu,           0],
        [nu, 1,            0],
        [0,  0, (1 - nu) / 2],
    ])


# Hole diameter as a share of the plate's smaller side, when none is given
HOLE_FRACTION = {'plate_hole': 0.44, 'beam_hole': 0.56}


def _hole_diameter(problem_type, width, height, hole_diameter=None) -> float:
    return hole_diameter or min(width, height) * HOLE_FRACTION[problem_type]


def _active_elements(problem_type: str, elements: np.ndarray,
                     nodes: np.ndarray, width: float, height: float,
                     hole_diameter: float | None = None) -> np.ndarray:
    if problem_type in HOLE_FRACTION:
        cx, cy = width / 2, height / 2
        r = _hole_diameter(problem_type, width, height, hole_diameter) / 2
        mask = []
        for elem in elements:
            c = nodes[elem].mean(axis=0)
            mask.append((c[0] - cx) ** 2 + (c[1] - cy) ** 2 > r ** 2)
        return np.array(mask)

    if problem_type == 'l_bracket':
        leg_w = width  * 0.35
        leg_h = height * 0.35
        mask = []
        for elem in elements:
            c = nodes[elem].mean(axis=0)
            mask.append(bool(c[0] <= leg_w or c[1] <= leg_h))
        return np.array(mask)

    if problem_type == 't_beam':
        web_x1   = width  * 0.375
        web_x2   = width  * 0.625
        flange_y = height * 0.70
        mask = []
        for elem in elements:
            c = nodes[elem].mean(axis=0)
            mask.append(bool((web_x1 <= c[0] <= web_x2) or (c[1] >= flange_y)))
        return np.array(mask)

    return np.ones(len(elements), dtype=bool)


def _setup_bc_load(problem_type: str, nodes: np.ndarray, elements: np.ndarray,
                   n_dof: int, width: float, height: float, load: float,
                   load_type: str = 'point', custom_loads: list | None = None):
    F = np.zeros(n_dof)
    constrained = set()
    # Custom loads replace the problem type's default load entirely (but the
    # default boundary fixities below are still applied) — the branches below
    # skip their default F[] assignment whenever custom_loads is supplied.
    use_default_load = not custom_loads

    def fix(idx, dofs=(0, 1)):
        for n in np.atleast_1d(idx):
            for d in dofs:
                constrained.add(2 * int(n) + d)

    def apply_top_udl(total):
        """Distribute total vertical force equally across all top-edge nodes."""
        top = np.where(np.isclose(nodes[:, 1], height))[0]
        per = total / len(top)
        for n in top:
            F[2 * n + 1] = per

    if problem_type == 'cantilever':
        fix(np.where(np.isclose(nodes[:, 0], 0))[0])
        if use_default_load:
            if load_type == 'distributed':
                apply_top_udl(load)
            else:
                right = np.where(np.isclose(nodes[:, 0], width))[0]
                mid = right[np.argmin(np.abs(nodes[right, 1] - height / 2))]
                F[2 * mid + 1] = load

    elif problem_type == 'simply_supported':
        bl = int(np.argmin(np.hypot(nodes[:, 0], nodes[:, 1])))
        br = int(np.argmin(np.hypot(nodes[:, 0] - width, nodes[:, 1])))
        fix(bl)
        fix(br, (1,))
        if use_default_load:
            if load_type == 'distributed':
                apply_top_udl(load)
            else:
                top = np.where(np.isclose(nodes[:, 1], height))[0]
                mid = top[np.argmin(np.abs(nodes[top, 0] - width / 2))]
                F[2 * mid + 1] = load

    elif problem_type == 'fixed_fixed':
        fix(np.where(np.isclose(nodes[:, 0], 0))[0])
        fix(np.where(np.isclose(nodes[:, 0], width))[0])
        if use_default_load:
            if load_type == 'distributed':
                apply_top_udl(load)
            else:
                dx = width / (2 * (len(np.unique(nodes[:, 0])) - 1))
                mid_col = np.where(np.abs(nodes[:, 0] - width / 2) < dx + 1e-9)[0]
                mid = mid_col[np.argmin(np.abs(nodes[mid_col, 1] - height / 2))]
                F[2 * mid + 1] = load

    elif problem_type == 'plate_hole':
        fix(np.where(np.isclose(nodes[:, 0], 0))[0])
        if use_default_load:
            right = np.where(np.isclose(nodes[:, 0], width))[0]
            per = abs(load) / len(right)
            for n in right:
                F[2 * n] = per

    elif problem_type == 'beam_hole':
        # Cantilever with tip load, same as cantilever
        fix(np.where(np.isclose(nodes[:, 0], 0))[0])
        if use_default_load:
            right = np.where(np.isclose(nodes[:, 0], width))[0]
            mid = right[np.argmin(np.abs(nodes[right, 1] - height / 2))]
            F[2 * mid + 1] = load

    elif problem_type == 'l_bracket':
        leg_w = width  * 0.35
        leg_h = height * 0.35
        # Fixed: top of vertical leg (y = height, x ≤ leg_w)
        top_vert = np.where(
            np.isclose(nodes[:, 1], height) & (nodes[:, 0] <= leg_w + 1e-9)
        )[0]
        fix(top_vert)
        if use_default_load:
            # Downward load at right end of horizontal leg (x = width, y ≤ leg_h)
            right_horiz = np.where(
                np.isclose(nodes[:, 0], width) & (nodes[:, 1] <= leg_h + 1e-9)
            )[0]
            if len(right_horiz) > 0:
                per = load / len(right_horiz)
                for n in right_horiz:
                    F[2 * n + 1] = per

    elif problem_type == 't_beam':
        web_x1 = width * 0.375
        web_x2 = width * 0.625
        # Pin-roller at bottom of web
        all_bottom = np.where(np.isclose(nodes[:, 1], 0))[0]
        in_web = (nodes[all_bottom, 0] >= web_x1 - 1e-9) & (nodes[all_bottom, 0] <= web_x2 + 1e-9)
        web_bottom = all_bottom[in_web]
        if len(web_bottom) == 0:
            web_bottom = all_bottom   # fallback
        pin    = web_bottom[np.argmin(nodes[web_bottom, 0])]
        roller = web_bottom[np.argmax(nodes[web_bottom, 0])]
        fix(pin)            # pin: both dofs
        fix(roller, (1,))   # roller: y dof only
        if use_default_load:
            # Distributed load on top flange (y = height, full width)
            top = np.where(np.isclose(nodes[:, 1], height))[0]
            per = load / len(top)
            for n in top:
                F[2 * n + 1] = per

    # Custom point loads — applied at arbitrary user-chosen nodes, on top of
    # whichever boundary fixities the problem type set up above.
    if custom_loads:
        for cl in custom_loads:
            n = int(cl['node'])
            F[2 * n]     += float(cl.get('fx', 0.0))
            F[2 * n + 1] += float(cl.get('fy', 0.0))

    # Constrain isolated nodes (not in any active element)
    active_set = set(elements.flatten())
    for n in range(len(nodes)):
        if n not in active_set:
            constrained.update([2 * n, 2 * n + 1])

    return sorted(constrained), F


def _weight(nodes: np.ndarray, elements: np.ndarray, density: float, t: float) -> np.ndarray:
    """Nodal forces from the part's own weight (equal rectangular Q4 elements)."""
    F = np.zeros(2 * len(nodes))
    if len(elements):
        dx, dy = nodes[elements[0][2]] - nodes[elements[0][0]]
        np.add.at(F, 2 * elements.flatten() + 1, -dx * dy * t * density * GRAVITY / 4)
    return F


def _reaction(nodes: np.ndarray, idx, R: np.ndarray, **info) -> dict:
    """Total force and moment a support puts on the part, about the support's center."""
    idx = np.asarray(idx, dtype=int)
    p, f = nodes[idx], R[idx]
    c = p.mean(axis=0)
    d = p - c
    return {**info, 'x': float(c[0]), 'y': float(c[1]),
            'fx': float(f[:, 0].sum()), 'fy': float(f[:, 1].sum()),
            'moment': float((d[:, 0] * f[:, 1] - d[:, 1] * f[:, 0]).sum())}


def _von_mises(sig: np.ndarray) -> np.ndarray:
    sx, sy, txy = np.asarray(sig).T
    return np.sqrt(sx ** 2 - sx * sy + sy ** 2 + 3 * txy ** 2)


def _out(a) -> list:
    """Plain numbers for the reply, rounded to 8 significant digits."""
    a = np.asarray(a, dtype=float)
    with np.errstate(divide='ignore'):
        p = np.where(a == 0, 0, 7 - np.floor(np.log10(np.abs(np.where(a == 0, 1, a)))))
    f = 10.0 ** np.clip(p, -300, 300)
    return (np.round(a * f) / f).tolist()


def _peak_info(nodes, used, node_vm, points, radius, sharp) -> dict:
    """The reported peak, and why it might not be trusted.

    points: nodes with a force or support squeezed into a single point. Theory
    gives infinite stress there, so everything within `radius` of one is left
    out of the peak (`near_point`). sharp: nodes at the ends of a clamped edge
    or at an inside corner. Their stress also grows as the mesh is refined, but
    the real part is stressed most there too, so it is counted and flagged.
    """
    near = np.zeros(len(nodes), dtype=bool)
    for n in points:
        near |= np.hypot(*(nodes - nodes[n]).T) <= radius
    counted = used & ~near
    if not counted.any():
        counted, near = used, np.zeros(len(nodes), dtype=bool)
    peak = int(np.argmax(np.where(counted, node_vm, -1)))
    top = float(node_vm[peak]) if used.any() else 0.0
    beside = any(np.hypot(*(nodes[peak] - nodes[n])) <= 2 * radius for n in points)
    return {
        'max_von_mises': top,
        'max_vm_node_idx': peak if top > 0 else -1,
        'peak_beside_point': bool(beside and top > 0),
        'near_point': np.where(near & used)[0].tolist(),
        'near_point_vm': float(node_vm[near & used].max()) if (near & used).any() else 0.0,
        'sharp': sorted(int(n) for n in sharp),
    }


# ── Rectangular grids: 4-node quadrilateral (Q4) elements, all the same size ──

_CORNERS = ((-1, -1), (1, -1), (1, 1), (-1, 1))


class _Grid:
    """A grid model that can be solved again with some elements removed."""

    def __init__(self, nx, ny, width, height, E, nu, thickness, density, self_weight,
                 problem_type, load_type, load, custom_loads=None, hole_diameter=None):
        self.nodes, every = create_mesh(nx, ny, width, height)
        self.elements = every[_active_elements(problem_type, every, self.nodes, width, height, hole_diameter)]
        if not len(self.elements):
            raise ValueError('Nothing is left of the part. Make the hole smaller or the mesh finer')
        self.nx, self.ny, self.width, self.height = nx, ny, width, height
        self.t, self.density, self.self_weight = thickness, density, self_weight
        self.problem_type, self.load_type, self.load = problem_type, load_type, load
        self.custom_loads = custom_loads
        self.D = _D(E, nu)
        corner_xy = self.nodes[self.elements[0]]
        g = 1 / np.sqrt(3)
        self.ke = np.zeros((8, 8))
        for xi, eta in ((-g, -g), (-g, g), (g, -g), (g, g)):
            B, detJ = _B_detJ(corner_xy, xi, eta)
            self.ke += B.T @ self.D @ B * detJ * thickness
        self.B0 = _B_detJ(corner_xy, 0.0, 0.0)[0]
        # Extending the strains at the four Gauss points out to the corners is,
        # for a rectangle, the same as evaluating them at the corners.
        self.Bc = np.array([_B_detJ(corner_xy, xi, eta)[0] for xi, eta in _CORNERS])
        # Bending gives this element a false shear strain everywhere but its
        # middle, so shear is read there and used for the whole element.
        self.Bc[:, 2] = self.B0[2]

    def solve(self, dead=()):
        """Unit answers for this set of removed elements: load and own weight apart."""
        live_mask = np.ones(len(self.elements), dtype=bool)
        live_mask[[i for i in dead if 0 <= i < len(live_mask)]] = False
        live = self.elements[live_mask]
        n_dof = 2 * len(self.nodes)
        constrained, F = _setup_bc_load(self.problem_type, self.nodes, live, n_dof, self.width, self.height,
                                        self.load, self.load_type, self.custom_loads)
        W = _weight(self.nodes, live, self.density, self.t) if self.self_weight else np.zeros(n_dof)
        dofs = np.stack([2 * live, 2 * live + 1], axis=2).reshape(len(live), 8)
        K = coo_matrix((np.tile(self.ke.ravel(), len(live)),
                        (np.repeat(dofs, 8, axis=1).ravel(), np.tile(dofs, 8).ravel())),
                       shape=(n_dof, n_dof)).tocsr()
        free = np.ones(n_dof, dtype=bool)
        free[constrained] = False
        free = np.where(free)[0]
        U = np.zeros((n_dof, 2))
        if len(free):
            rhs = np.column_stack([F, W])[free]
            with warnings.catch_warnings():
                warnings.simplefilter('ignore')
                try:
                    U[free] = splu(K[free][:, free].tocsc(), permc_spec='MMD_AT_PLUS_A').solve(rhs)
                except RuntimeError:  # singular: a piece has come loose
                    U[:] = np.nan
        loaded = set((np.nonzero(F)[0] // 2).tolist())
        lost_load = bool(loaded) and loaded.isdisjoint(live.flatten().tolist())
        return {'live_mask': live_mask, 'live': live, 'K': K, 'F': F, 'W': W, 'U': U,
                'constrained': constrained, 'lost_load': lost_load}

    def result(self, sol, factor=1.0) -> dict:
        nodes, elements = self.nodes, self.elements
        n_nodes = len(nodes)
        live, live_mask = sol['live'], sol['live_mask']
        U = factor * sol['U'][:, 0] + sol['U'][:, 1]
        F = factor * sol['F'] + sol['W']
        # A detached piece makes the displacements undefined or absurdly large
        collapsed = sol['lost_load'] or not np.all(np.isfinite(U)) \
            or float(np.max(np.abs(U))) > 10 * max(self.width, self.height)
        if collapsed:
            U = np.zeros(2 * n_nodes)

        u_e = U.reshape(-1, 2)[elements].reshape(len(elements), 8)
        eps = u_e @ self.B0.T
        sig = eps @ self.D
        eps[~live_mask], sig[~live_mask] = 0, 0

        acc, cnt = np.zeros((n_nodes, 3)), np.zeros(n_nodes)
        for k in range(4):
            np.add.at(acc, live[:, k], u_e[live_mask] @ self.Bc[k].T @ self.D)
            np.add.at(cnt, live[:, k], 1)
        node_stress = acc / np.maximum(cnt, 1)[:, None]
        node_vm = _von_mises(node_stress)

        used = cnt > 0
        dx, dy = nodes[elements[0][2]] - nodes[elements[0][0]]
        points, sharp = self._special_nodes(sol, used)
        radius = max(0.15 * min(self.width, self.height), 1.01 * max(dx, dy))
        R = np.zeros((n_nodes, 2)) if collapsed else (sol['K'] @ U - F).reshape(-1, 2)
        held = np.intersect1d(np.unique(np.array(sol['constrained'], dtype=int) // 2), np.where(used)[0])
        if self.problem_type in ('simply_supported', 'fixed_fixed', 't_beam'):
            left = nodes[held, 0] < self.width / 2
            groups = [('Left support', held[left]), ('Right support', held[~left])]
        else:
            groups = [('Support', held)]

        elem_vm = _von_mises(sig)
        U_mag = np.hypot(U[0::2], U[1::2])
        out = {
            'nx': self.nx, 'ny': self.ny,
            'element': 'Q4',
            'nodes': _out(nodes),
            'elements': elements.tolist(),
            'node_count': int(used.sum()), 'dofs': int(2 * used.sum()),
            'displacements': _out(U.reshape(-1, 2)),
            'von_mises': _out(elem_vm),
            'node_vm': _out(node_vm),
            'node_stress': _out(node_stress),
            'stresses': _out(sig),
            'strain_mag': _out(np.sqrt((eps ** 2).sum(axis=1))),
            'max_displacement': float(U_mag.max()),
            'max_disp_node_idx': int(U_mag.argmax()) if U_mag.max() > 0 else -1,
            'max_element_vm': float(elem_vm.max()),
            **_peak_info(nodes, used, node_vm, points, radius, sharp),
            'reactions': [_reaction(nodes, idx, R, name=name) for name, idx in groups if len(idx)],
            'area': float(dx * dy * len(live)),
            'problem_type': self.problem_type,
            'load_type': self.load_type,
            'collapsed': bool(collapsed),
        }
        return out

    def _special_nodes(self, sol, used):
        """(nodes with a point force or point support, nodes at sharp corners)"""
        x, y = self.nodes.T
        near = lambda px, py: int(np.argmin(np.hypot(x - px, y - py)))
        w, h = self.width, self.height
        loaded = np.unique(np.nonzero(sol['F'])[0] // 2)
        points = set(loaded.tolist()) if self.custom_loads or len(loaded) == 1 else set()
        sharp = set()
        if self.problem_type in ('cantilever', 'beam_hole', 'plate_hole'):
            sharp = {near(0, 0), near(0, h)}
        elif self.problem_type == 'fixed_fixed':
            sharp = {near(0, 0), near(0, h), near(w, 0), near(w, h)}
        elif self.problem_type in ('simply_supported', 't_beam'):
            points |= set((np.array(sol['constrained']) // 2).tolist()) & set(np.where(used)[0].tolist())
        # Inside corners of a stepped outline: nodes shared by exactly three elements
        count = np.bincount(sol['live'].flatten(), minlength=len(self.nodes))
        sharp |= set(np.where(count == 3)[0].tolist())
        return points, sharp


GRID_MODELS = ('cantilever', 'simply_supported', 'fixed_fixed')


def solve_fem(nx: int = 16, ny: int = 8, width: float = 2.0, height: float = 0.5,
              E: float = 200e9, nu: float = 0.3, load: float = -10_000.0,
              problem_type: str = 'cantilever', load_type: str = 'point',
              custom_loads: list | None = None, thickness: float = 1.0,
              density: float = 0.0, self_weight: bool = False, mesh_density: int = 16,
              hole_diameter: float | None = None, fillet: float = 0.0) -> dict:
    """Solve a ready-made model. Plain beams use a grid; models with holes or
    inside corners use the drawn-shape solver, so holes are truly round."""
    if problem_type not in GRID_MODELS:
        return _solve_outline_model(problem_type, width, height, load, hole_diameter, fillet,
                                    E=E, nu=nu, mesh_density=mesh_density, custom_loads=custom_loads,
                                    thickness=thickness, density=density, self_weight=self_weight)
    grid = _Grid(nx, ny, width, height, E, nu, thickness, density, self_weight,
                 problem_type, load_type, load, custom_loads)
    return grid.result(grid.solve())


def solve_fem_crack_step(nx: int = 16, ny: int = 8, width: float = 2.0, height: float = 0.5,
                         E: float = 200e9, nu: float = 0.3, load: float = -10_000.0,
                         problem_type: str = 'cantilever', load_type: str = 'point',
                         excluded_elements: list | None = None, thickness: float = 1.0,
                         density: float = 0.0, self_weight: bool = False,
                         hole_diameter: float | None = None) -> dict:
    """Any model on a grid, with some elements removed. Removed elements stay in
    the reply with zero stress, so element numbers do not change."""
    grid = _Grid(nx, ny, width, height, E, nu, thickness, density, self_weight,
                 problem_type, load_type, load, hole_diameter=hole_diameter)
    return grid.result(grid.solve(excluded_elements or []))


# Parts of a result that change from one step of a failure test to the next
_STEP_KEYS = ('displacements', 'von_mises', 'node_vm', 'node_stress', 'stresses', 'strain_mag',
              'max_displacement', 'max_disp_node_idx', 'max_element_vm', 'max_von_mises', 'max_vm_node_idx',
              'peak_beside_point', 'near_point', 'near_point_vm', 'sharp', 'reactions', 'area', 'node_count', 'dofs')


def run_crack_test(notch: int, yield_strength: float, steps: int = 20, **model) -> dict:
    """Raise the load from zero in equal steps. After each step, every element
    whose center is above the yield strength is removed for good."""
    grid = _Grid(**model)
    failed, sol, base, out, broke_at = {int(notch)}, None, None, [], None
    for s in range(steps + 1):
        sol = sol or grid.solve(failed)
        data = grid.result(sol, s / steps)
        if data['collapsed']:
            broke_at = s
            break
        base = base or {k: v for k, v in data.items() if k not in _STEP_KEYS}
        over = {i for i, v in enumerate(data['von_mises']) if v > yield_strength}
        if not over <= failed:
            failed, sol = failed | over, None
        out.append({'load_factor': s / steps, 'failed': sorted(failed), 'data': {k: data[k] for k in _STEP_KEYS}})
    return {'base': base, 'steps': out, 'broke_at': None if broke_at is None else broke_at / steps}


# ── Custom polygon shapes: quadratic (6-node) triangle elements ──

def _polygon_area(poly: np.ndarray) -> float:
    x, y = poly[:, 0], poly[:, 1]
    return float(np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y) / 2.0)


def _point_in_polygon(px: float, py: float, poly: np.ndarray) -> bool:
    n = len(poly)
    inside = False
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > py) != (yj > py)) and \
           (px < (xj - xi) * (py - yi) / (yj - yi + 1e-300) + xi):
            inside = not inside
        j = i
    return inside


def _points_in_polygon(px, py, poly: np.ndarray) -> np.ndarray:
    inside = np.zeros(len(px), dtype=bool)
    for (xi, yi), (xj, yj) in zip(poly, np.roll(poly, 1, axis=0)):
        crosses = (yi > py) != (yj > py)
        inside ^= crosses & (px < (xj - xi) * (py - yi) / (yj - yi + 1e-300) + xi)
    return inside


def _segment_distance(pts: np.ndarray, a: np.ndarray, b: np.ndarray) -> np.ndarray:
    d = b - a
    t = np.clip((pts - a) @ d / max(float(d @ d), 1e-300), 0, 1)
    return np.hypot(*(pts - (a + t[:, None] * d)).T)


def _edge_distance(px: float, py: float, poly: np.ndarray) -> float:
    p = np.array([[px, py]])
    return min(float(_segment_distance(p, poly[i], poly[(i + 1) % len(poly)])[0])
               for i in range(len(poly)))


def _triangle_area(a, b, c) -> float:
    return abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2.0


def _check_holes(poly: np.ndarray, holes: list):
    for i, (x, y, r) in enumerate(holes):
        gap = _edge_distance(x, y, poly) - r
        if not _point_in_polygon(x, y, poly) or gap < 0.05 * r:
            raise ValueError(f'Hole {i + 1} is too close to the edge. Move it or make it smaller')
        for x2, y2, r2 in holes[:i]:
            if np.hypot(x - x2, y - y2) - r - r2 < 0.05 * min(r, r2):
                raise ValueError(f'Hole {i + 1} is too close to another hole')


def triangulate_polygon(points, target_n: int = 16, holes: list | None = None, arcs: list | None = None):
    """Mesh the inside of a closed polygon, minus round holes given as (x, y, r).

    Nodes are placed along the edges and hole rims, on rings that grow coarser
    away from each hole, and on a regular grid elsewhere. A Delaunay
    triangulation is then trimmed to the triangles that lie in the part. arcs are
    rounded inside corners (x, y, r) whose outline is already part of points; they
    only make the mesh finer nearby.
    """
    poly = np.array(points, dtype=float)
    if _polygon_area(poly) < 0:
        poly = poly[::-1]
    holes = holes or []
    _check_holes(poly, holes)

    minx, miny = poly.min(axis=0)
    maxx, maxy = poly.max(axis=0)
    step = max(max(maxx - minx, maxy - miny) / max(target_n, 1), 1e-6)

    # Rims need enough sides to look and act round, and more in narrow gaps
    rims = []
    for i, (x, y, r) in enumerate(holes):
        gap = _edge_distance(x, y, poly) - r
        for k, (x2, y2, r2) in enumerate(holes):
            if k != i:
                gap = min(gap, np.hypot(x - x2, y - y2) - r - r2)
        rims.append(int(np.clip(np.ceil(2 * np.pi * r / min(step, gap)), 48, 160)))

    rounds = holes + list(arcs or [])
    rims += [int(np.clip(np.ceil(2 * np.pi * r / step), 40, 160)) for _, _, r in arcs or []]
    finest = min([step] + [2 * np.pi * h[2] / n for h, n in zip(rounds, rims)])

    def hole_gap(p):
        return min((abs(np.hypot(p[0] - x, p[1] - y) - r) for x, y, r in rounds), default=np.inf)

    boundary_pts = []

    def add_edge(p1, p2):
        length = np.hypot(*(p2 - p1))
        if length > max(hole_gap((p1 + p2) / 2), 1.2 * finest):
            mid = (p1 + p2) / 2
            add_edge(p1, mid); add_edge(mid, p2)
        else:
            boundary_pts.append(p1)

    for i in range(len(poly)):
        p1, p2 = poly[i], poly[(i + 1) % len(poly)]
        n = max(1 if hole_gap((p1 + p2) / 2) < 0.1 * finest else 2, int(np.ceil(np.hypot(*(p2 - p1)) / step - 1e-9)))
        for t in range(n):
            add_edge(p1 + (t / n) * (p2 - p1), p1 + ((t + 1) / n) * (p2 - p1))

    def ring(x, y, r, n, turn=0.0):
        a = 2 * np.pi * (np.arange(n) + turn) / n
        return np.column_stack([x + r * np.cos(a), y + r * np.sin(a)])

    start = np.vstack([boundary_pts] + [ring(*h, n) for h, n in zip(holes, rims)])

    # Candidate inside points with the spacing wanted there, finest first
    candidates = []
    for (x, y, r), n in zip(rounds, rims):
        space, k = 2 * np.pi * r / n, 1
        rr = r + 0.9 * space
        while space < 0.9 * step and rr < r + 6 * step:
            count = max(8, int(round(2 * np.pi * rr / space)))
            candidates += [(p[0], p[1], space) for p in ring(x, y, rr, count, 0.5 * (k % 2))]
            space, k = min(space * 1.3, step), k + 1
            rr += 0.9 * space
    candidates.sort(key=lambda c: c[2])
    x = minx + step / 2
    while x < maxx:
        y = miny + step / 2
        while y < maxy:
            candidates.append((x, y, step))
            y += step
        x += step

    if candidates:
        cand = np.array(candidates)
        gap = np.min([np.hypot(cand[:, 0] - x, cand[:, 1] - y) - r for x, y, r in holes] + [np.full(len(cand), np.inf)], axis=0)
        cand = cand[(gap >= 0.4 * cand[:, 2]) & _points_in_polygon(cand[:, 0], cand[:, 1], poly)]
        edge = np.min([_segment_distance(cand[:, :2], poly[i], poly[(i + 1) % len(poly)]) for i in range(len(poly))], axis=0)
        cand = cand[edge > 0.4 * cand[:, 2]]
        reach = np.min(np.hypot(cand[:, None, 0] - start[None, :, 0], cand[:, None, 1] - start[None, :, 1]), axis=1)
        cand = cand[reach > 0.6 * cand[:, 2]]
    else:
        cand = np.zeros((0, 3))
    accepted, n_ok = np.vstack([start, cand[:, :2]]), len(start)
    for x, y, space in cand:
        new = accepted[len(start):n_ok]
        if not len(new) or np.min((new[:, 0] - x) ** 2 + (new[:, 1] - y) ** 2) > (0.6 * space) ** 2:
            accepted[n_ok] = x, y
            n_ok += 1
    accepted = accepted[:n_ok]

    all_pts = np.unique(accepted.round(decimals=9), axis=0)
    if len(all_pts) < 3:
        raise ValueError('Not enough points to triangulate this shape')
    try:
        tri = Delaunay(all_pts)
    except QhullError:
        raise ValueError('Shape is degenerate — try a larger or less collinear outline')

    tris = tri.simplices
    a, b, c = (all_pts[tris[:, k]] for k in range(3))
    mid = (a + b + c) / 3
    # Rounding can leave hair-thin triangles along slanted edges
    area = np.abs((b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (c[:, 0] - a[:, 0]) * (b[:, 1] - a[:, 1])) / 2
    keep = (area >= 1e-5 * finest ** 2) & _points_in_polygon(mid[:, 0], mid[:, 1], poly)
    for (x, y, r), n in zip(holes, rims):
        keep &= np.hypot(mid[:, 0] - x, mid[:, 1] - y) >= r * np.cos(np.pi / n)
    return all_pts, tris[keep].astype(int)


def _quadratic_mesh(corners: np.ndarray, tris: np.ndarray):
    """Add a node at the middle of every triangle side.

    Corner nodes keep their indices, so callers that only know about corners
    (the viewer, custom loads) are unaffected. Returns all nodes, the 6-node
    connectivity (corners, then sides 12, 23, 31) and a side -> node lookup.
    """
    mids: dict = {}
    extra = []

    def mid(a, b):
        key = (min(a, b), max(a, b))
        if key not in mids:
            mids[key] = len(corners) + len(extra)
            extra.append((corners[a] + corners[b]) / 2)
        return mids[key]

    conn = []
    for a, b, c in tris.tolist():
        (x1, y1), (x2, y2), (x3, y3) = corners[a], corners[b], corners[c]
        if (x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1) < 0:
            b, c = c, b
        conn.append([a, b, c, mid(a, b), mid(b, c), mid(c, a)])
    return np.vstack([corners, np.array(extra)]), np.array(conn, dtype=int), mids


def _t6_geometry(P: np.ndarray):
    """Side vectors and doubled areas for corner coordinates P of shape (m, 3, 2)."""
    x, y = P[..., 0], P[..., 1]
    b = np.stack([y[:, 1] - y[:, 2], y[:, 2] - y[:, 0], y[:, 0] - y[:, 1]], axis=1)
    c = np.stack([x[:, 2] - x[:, 1], x[:, 0] - x[:, 2], x[:, 1] - x[:, 0]], axis=1)
    twoA = x[:, 0] * b[:, 0] + x[:, 1] * b[:, 1] + x[:, 2] * b[:, 2]
    return np.stack([b, c], axis=2) / twoA[:, None, None], twoA / 2


def _t6_B(gradL: np.ndarray, L) -> np.ndarray:
    """Strain-displacement matrices (m, 3, 12) at area coordinates L."""
    g = [(4 * L[i] - 1) * gradL[:, i] for i in range(3)]
    g += [4 * (L[i] * gradL[:, j] + L[j] * gradL[:, i]) for i, j in ((0, 1), (1, 2), (2, 0))]
    B = np.zeros((len(gradL), 3, 12))
    for k, d in enumerate(g):
        B[:, 0, 2 * k]     = d[:, 0]
        B[:, 1, 2 * k + 1] = d[:, 1]
        B[:, 2, 2 * k]     = d[:, 1]
        B[:, 2, 2 * k + 1] = d[:, 0]
    return B


def _place_nodes(place: dict, poly: np.ndarray, holes: list, corners: np.ndarray) -> list:
    """Corner-node indices on an edge (in order), at a corner, or around a hole
    rim (in order, with the first repeated at the end to close the loop)."""
    i, kind = int(place['index']), place['kind']
    if not 0 <= i < (len(holes) if kind == 'hole' else len(poly)):
        raise ValueError('A support or load is on a place that no longer exists')
    tol = 1e-6 * float(np.max(np.ptp(poly, axis=0)))
    if kind == 'hole':
        x, y, r = holes[i]
        d = corners - (x, y)
        on = np.where(np.abs(np.hypot(*d.T) - r) < tol)[0]
        on = on[np.argsort(np.arctan2(d[on, 1], d[on, 0]))].tolist()
        return on + on[:1]
    a = poly[i]
    if kind == 'corner':
        return [int(np.argmin(np.hypot(*(corners - a).T)))]
    b = poly[(i + 1) % len(poly)]
    on = np.where(_segment_distance(corners, a, b) < tol)[0]
    return on[np.argsort((corners[on] - a) @ (b - a))].tolist()


def _outward(place: dict, poly: np.ndarray) -> np.ndarray:
    """Unit vector pointing out of the shape at an edge or corner."""
    n, i = len(poly), int(place['index'])
    if place['kind'] == 'hole':
        return np.array([0.0, 1.0])  # no single direction
    if place['kind'] == 'corner':
        a = _outward({'kind': 'edge', 'index': (i - 1) % n}, poly)
        v = a + _outward({'kind': 'edge', 'index': i}, poly)
        return v / np.hypot(*v) if np.hypot(*v) > 1e-6 else a
    d = poly[(i + 1) % n] - poly[i]
    side = 1 if _polygon_area(poly) > 0 else -1
    return side * np.array([d[1], -d[0]]) / np.hypot(*d)


def solve_custom_shape(points, E: float = 200e9, nu: float = 0.3, mesh_density: int = 16,
                       supports: list | None = None, loads: list | None = None,
                       custom_loads: list | None = None, holes: list | None = None,
                       thickness: float = 1.0, density: float = 0.0, self_weight: bool = False,
                       arcs: list | None = None) -> dict:
    """Solve a drawn outline with user-chosen supports and loads.

    supports: {kind: 'edge'|'corner'|'hole', index, type: 'fixed'|'sliding'}. A
    sliding edge may move along itself but not across; a sliding corner rests on
    level ground (free sideways); a sliding hole turns around a pin. loads:
    {kind, index, fx, fy} in newtons for the whole place, or {kind, index, push}
    for an even pressure into the part adding up to push newtons. custom_loads
    (node forces) replace loads if given. holes: [x, y, radius] in meters.
    """
    if len(points) < 3:
        raise ValueError('Need at least 3 points to form a shape')
    poly = np.array(points, dtype=float)
    if abs(_polygon_area(poly)) < 1e-9:
        raise ValueError('Polygon has zero area — points may be collinear')
    if not supports:
        raise ValueError('Hold the part somewhere: add at least one support')
    if not loads and not custom_loads and not self_weight:
        raise ValueError('Add at least one load')

    holes = [tuple(map(float, h)) for h in holes or []]
    corners, tris = triangulate_polygon(points, target_n=mesh_density, holes=holes, arcs=arcs)
    if len(tris) == 0:
        raise ValueError('Failed to generate a mesh — try a simpler or larger shape')
    nodes, conn, mids = _quadratic_mesh(corners, tris)
    n_corner, n_dof = len(corners), 2 * len(nodes)
    D = _D(E, nu)

    # ── Stiffness ──
    gradL, area = _t6_geometry(nodes[conn[:, :3]])
    ke = np.zeros((len(conn), 12, 12))
    for L in ((2/3, 1/6, 1/6), (1/6, 2/3, 1/6), (1/6, 1/6, 2/3)):
        B = _t6_B(gradL, L)
        ke += np.einsum('mji,jk,mkl,m->mil', B, D, B, area * thickness / 3)
    dofs = np.stack([2 * conn, 2 * conn + 1], axis=2).reshape(len(conn), 12)
    K = coo_matrix((ke.ravel(), (np.repeat(dofs, 12, axis=1).ravel(), np.tile(dofs, 12).ravel())),
                   shape=(n_dof, n_dof)).tocsr()

    # ── Supports: each held node is fixed, or left one direction to slide in ──
    slide: dict = {}
    support_out, support_nodes = [], []
    for s in supports:
        on = _place_nodes(s, poly, holes, corners)
        support_out.append({'kind': s['kind'], 'type': s['type'], 'nodes': on,
                            'outward': _outward(s, poly).tolist()})
        held = list(dict.fromkeys(on + [mids[k] for k in ((min(p), max(p)) for p in zip(on, on[1:])) if k in mids]))
        support_nodes.append([n for n in held if n not in slide])
        for n in held:
            if s['type'] == 'fixed':
                direction = None
            elif s['kind'] == 'corner':
                direction = np.array([1.0, 0.0])
            elif s['kind'] == 'hole':
                d = nodes[n] - holes[int(s['index'])][:2]
                direction = np.array([-d[1], d[0]]) / np.hypot(*d)
            else:
                i = int(s['index'])
                d = poly[(i + 1) % len(poly)] - poly[i]
                direction = d / np.hypot(*d)
            if n in slide and direction is not None and slide[n] is not None \
                    and abs(slide[n][0] * direction[1] - slide[n][1] * direction[0]) < 1e-9:
                continue
            slide[n] = None if n in slide else direction

    # The part must not be able to shift or rotate as a whole
    center, size = poly.mean(axis=0), float(np.max(np.ptp(poly, axis=0)))
    blocked = []
    for n, d in slide.items():
        x, y = (nodes[n] - center) / size
        for nx_, ny_ in ([(1, 0), (0, 1)] if d is None else [(-d[1], d[0])]):
            blocked.append([nx_, ny_, x * ny_ - y * nx_])
    if np.linalg.matrix_rank(np.array(blocked), tol=1e-6) < 3:
        raise ValueError('The part can still slide or spin. Add another support')

    # ── Loads ──
    F = np.zeros(n_dof)
    load_out = []
    if custom_loads:
        for cl in custom_loads:
            n = int(cl['node'])
            if not 0 <= n < n_corner:
                raise ValueError('A custom load is on a point that no longer exists')
            F[2 * n]     += float(cl.get('fx', 0.0))
            F[2 * n + 1] += float(cl.get('fy', 0.0))
    else:
        for ld in loads or []:
            on = _place_nodes(ld, poly, holes, corners)
            push, out = ld.get('push'), _outward(ld, poly)
            f = np.array([float(ld.get('fx', 0.0)), float(ld.get('fy', 0.0))]) if push is None else -push * out
            load_out.append({'kind': ld['kind'], 'index': int(ld['index']), 'nodes': on, 'push': push,
                             'fx': float(f[0]), 'fy': float(f[1]), 'outward': out.tolist()})
            if len(on) == 1:
                F[2 * on[0]:2 * on[0] + 2] += f
                continue
            total = sum(float(np.hypot(*(corners[b] - corners[a]))) for a, b in zip(on, on[1:]))
            for a, b in zip(on, on[1:]):
                share = f * float(np.hypot(*(corners[b] - corners[a]))) / total
                if push is not None and ld['kind'] == 'hole':
                    d = (corners[a] + corners[b]) / 2 - holes[int(ld['index'])][:2]
                    share = np.hypot(*share) * d / np.hypot(*d)
                m = mids.get((min(a, b), max(a, b)))
                # An even pull on a quadratic side splits 1/6, 4/6, 1/6
                parts = [(a, 1/2), (b, 1/2)] if m is None else [(a, 1/6), (m, 4/6), (b, 1/6)]
                for n, w in parts:
                    F[2 * n:2 * n + 2] += share * w

    if self_weight:
        # The weight of a quadratic triangle is carried by its side nodes
        for k in (3, 4, 5):
            np.add.at(F, 2 * conn[:, k] + 1, -area * thickness * density * GRAVITY / 3)

    # ── Solve on the directions that are still free to move ──
    used = np.zeros(len(nodes), dtype=bool)
    used[conn] = True
    rows, cols, vals, q = [], [], [], 0
    for n in np.where(used)[0].tolist():
        basis = ((1.0, 0.0), (0.0, 1.0)) if n not in slide else () if slide[n] is None else (slide[n],)
        for dx, dy in basis:
            rows += [2 * n, 2 * n + 1]; cols += [q, q]; vals += [dx, dy]
            q += 1
    U = np.zeros(n_dof)
    if q:
        T = coo_matrix((vals, (rows, cols)), shape=(n_dof, q)).tocsr()
        U = T @ spsolve((T.T @ K @ T).tocsc(), T.T @ F, permc_spec='MMD_AT_PLUS_A')
        if not np.all(np.isfinite(U)):
            raise ValueError('This shape could not be solved. Check that its sides do not cross')

    # ── Stress and strain ──
    u_e = U[dofs]
    def strain_at(L):
        return np.einsum('mij,mj->mi', _t6_B(gradL, L), u_e)

    eps = strain_at((1/3, 1/3, 1/3))
    sig = eps @ D
    elem_vm = _von_mises(sig)

    # Average the stress components of neighbouring elements at each corner
    acc, cnt = np.zeros((n_corner, 3)), np.zeros(n_corner)
    for k, L in enumerate(((1, 0, 0), (0, 1, 0), (0, 0, 1))):
        np.add.at(acc, conn[:, k], strain_at(L) @ D)
        np.add.at(cnt, conn[:, k], 1)
    node_stress = acc / np.maximum(cnt, 1)[:, None]
    node_vm = _von_mises(node_stress)
    R = (K @ U - F).reshape(-1, 2)

    Uc = U[:2 * n_corner].reshape(-1, 2)
    U_mag = np.hypot(*Uc.T)
    moved = float(U_mag.max()) > 0

    # Where theory has no finite stress: point forces and supports, the ends of
    # clamped edges, and sharp inside corners
    def corner_node(i):
        return int(np.argmin(np.hypot(*(corners - poly[i % len(poly)]).T)))
    points_at = {int(cl['node']) for cl in custom_loads or []}
    points_at |= {p['nodes'][0] for p in support_out + load_out if p['kind'] == 'corner'}
    clamped = {int(s['index']) for s in supports if s['kind'] == 'edge' and s['type'] == 'fixed'}
    n = len(poly)
    turn = 1 if _polygon_area(poly) > 0 else -1
    sharp = {corner_node(i) for i in clamped if (i - 1) % n not in clamped} \
        | {corner_node(i + 1) for i in clamped if (i + 1) % n not in clamped}
    before, after = poly - np.roll(poly, 1, axis=0), np.roll(poly, -1, axis=0) - poly
    angle = turn * np.arctan2(before[:, 0] * after[:, 1] - before[:, 1] * after[:, 0], (before * after).sum(axis=1))
    sharp |= {corner_node(i) for i in np.where(angle < -np.radians(20))[0]}
    at_corner = used[:n_corner]
    biggest = float(np.sqrt(area.max() * 2))
    radius = max(min(0.15 * float(np.min(np.ptp(poly, axis=0))), 0.1 * float(np.sqrt(area.sum()))), 0.5 * biggest)

    return {
        'nx': 0,
        'ny': 0,
        'element': 'T6',
        'nodes': corners.tolist(),
        'elements': conn[:, :3].tolist(),
        'node_count': int(used.sum()),
        'dofs': int(2 * used.sum()),
        'displacements': _out(Uc),
        'von_mises': _out(elem_vm),
        'node_vm': _out(node_vm),
        'stresses': _out(sig),
        'strain_mag': _out(np.sqrt((eps ** 2).sum(axis=1))),
        'max_displacement': float(U_mag.max()),
        'max_disp_node_idx': int(U_mag.argmax()) if moved else -1,
        'max_element_vm': float(elem_vm.max()),
        **_peak_info(corners, at_corner, node_vm, points_at, radius, sharp),
        'problem_type': 'custom',
        'load_type': 'custom' if custom_loads else 'point',
        'supports': support_out,
        'node_stress': _out(node_stress),
        'reactions': [_reaction(nodes, idx, R, kind=s['kind'], index=int(s['index']), type=s['type'])
                      for s, idx in zip(supports, support_nodes) if idx],
        'area': float(area.sum()),
        'holes': [{'cx': x, 'cy': y, 'r': r} for x, y, r in holes],
        'loads': load_out,
    }


# ── Ready-made models with holes and inside corners, built as outlines ──

BRACKET_LEG, WEB_SHARE, FLANGE_SHARE = 0.35, 0.25, 0.30


def _round_corner(corner, a, b, r):
    """Points of a fillet at an inside corner whose sides run towards a and b."""
    corner, a, b = (np.array(p, dtype=float) for p in (corner, a, b))
    u, v = (a - corner) / np.hypot(*(a - corner)), (b - corner) / np.hypot(*(b - corner))
    center = corner + r * (u + v)
    angles = [np.arctan2(*(corner + r * w - center)[::-1]) for w in (u, v)]
    sweep = (angles[1] - angles[0] + np.pi) % (2 * np.pi) - np.pi
    arc = [(center + r * np.array([np.cos(angles[0] + sweep * k / 10), np.sin(angles[0] + sweep * k / 10)])).tolist()
           for k in range(11)]
    return arc, (float(center[0]), float(center[1]), float(r))


def _solve_outline_model(problem_type, w, h, load, hole_diameter=None, fillet=0.0, **solver) -> dict:
    holes, arcs = [], []
    named = None
    if problem_type in HOLE_FRACTION:
        d = _hole_diameter(problem_type, w, h, hole_diameter)
        if d > 0.9 * min(w, h):
            raise ValueError('The hole is too big for this part')
        holes = [(w / 2, h / 2, d / 2)]
    if problem_type == 'plate_hole':
        points = [[0, 0], [w, 0], [w, h], [0, h]]
        supports = [{'kind': 'edge', 'index': 3, 'type': 'fixed'}]
        loads = [{'kind': 'edge', 'index': 1, 'fx': abs(load)}]
    elif problem_type == 'beam_hole':
        points = [[0, 0], [w, 0], [w, h / 2], [w, h], [0, h]]
        supports = [{'kind': 'edge', 'index': 4, 'type': 'fixed'}]
        loads = [{'kind': 'corner', 'index': 2, 'fy': load}]
    elif problem_type == 'l_bracket':
        lw, lh = w * BRACKET_LEG, h * BRACKET_LEG
        inside = [[lw, lh]]
        if fillet > 0:
            if fillet > 0.8 * min(w - lw, h - lh):
                raise ValueError('The corner radius is too big for this part')
            inside, arc = _round_corner((lw, lh), (w, lh), (lw, h), fillet)
            arcs = [arc]
        points = [[0, 0], [w, 0], [w, lh], *inside, [lw, h], [0, h]]
        supports = [{'kind': 'edge', 'index': len(points) - 2, 'type': 'fixed'}]
        loads = [{'kind': 'edge', 'index': 1, 'fy': load}]
    elif problem_type == 't_beam':
        x1, x2, y = w * (0.5 - WEB_SHARE / 2), w * (0.5 + WEB_SHARE / 2), h * (1 - FLANGE_SHARE)
        right, left = [[x2, y]], [[x1, y]]
        if fillet > 0:
            if fillet > 0.8 * min(x1, y):
                raise ValueError('The corner radius is too big for this part')
            right, arc_r = _round_corner((x2, y), (x2, 0), (w, y), fillet)
            left, arc_l = _round_corner((x1, y), (0, y), (x1, 0), fillet)
            arcs = [arc_r, arc_l]
        points = [[x1, 0], [x2, 0], *right, [w, y], [w, h], [0, h], [0, y], *left]
        supports = [{'kind': 'corner', 'index': 0, 'type': 'fixed'}, {'kind': 'corner', 'index': 1, 'type': 'sliding'}]
        loads = [{'kind': 'edge', 'index': 3 + len(right), 'fy': load}]
        named = ('Left support', 'Right support')
    else:
        raise ValueError('Unknown model')
    r = solve_custom_shape(points, supports=supports, loads=loads, holes=holes, arcs=arcs, **solver)
    for k, reaction in enumerate(r['reactions']):
        reaction['name'] = named[k] if named else 'Support'
    return {**r, 'problem_type': problem_type}
