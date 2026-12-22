import numpy as np
from scipy.sparse import coo_matrix, lil_matrix
from scipy.sparse.linalg import spsolve
from scipy.spatial import Delaunay
from scipy.spatial import QhullError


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


def _ke(nodes_e: np.ndarray, D: np.ndarray, t: float = 1.0) -> np.ndarray:
    gp = [-1 / np.sqrt(3), 1 / np.sqrt(3)]
    ke = np.zeros((8, 8))
    for xi in gp:
        for eta in gp:
            B, detJ = _B_detJ(nodes_e, xi, eta)
            ke += B.T @ D @ B * detJ * t
    return ke


def _active_elements(problem_type: str, elements: np.ndarray,
                     nodes: np.ndarray, width: float, height: float) -> np.ndarray:
    if problem_type == 'plate_hole':
        cx, cy = width / 2, height / 2
        r = min(width, height) * 0.22
        mask = []
        for elem in elements:
            c = nodes[elem].mean(axis=0)
            mask.append((c[0] - cx) ** 2 + (c[1] - cy) ** 2 > r ** 2)
        return np.array(mask)

    if problem_type == 'beam_hole':
        cx, cy = width / 2, height / 2
        r = height * 0.28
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


def _preset_extras(problem_type, nodes, elements, constrained, K, U, F, elem_stress, width, t) -> dict:
    """Nodal stress components, support forces and area shared by the preset solvers."""
    used = np.unique(elements)
    acc, cnt = np.zeros((len(nodes), 3)), np.zeros(len(nodes))
    for k in range(4):
        np.add.at(acc, elements[:, k], np.array(elem_stress))
        np.add.at(cnt, elements[:, k], 1)
    R = (K @ U - F).reshape(-1, 2)
    held = np.intersect1d(np.unique(np.array(constrained, dtype=int) // 2), used)
    if problem_type in ('simply_supported', 'fixed_fixed', 't_beam'):
        left = nodes[held, 0] < width / 2
        groups = [('Left support', held[left]), ('Right support', held[~left])]
    else:
        groups = [('Support', held)]
    dx, dy = nodes[elements[0][2]] - nodes[elements[0][0]] if len(elements) else (0, 0)
    return {
        'node_stress': (acc / np.maximum(cnt, 1)[:, None]).tolist(),
        'reactions': [_reaction(nodes, idx, R, name=name) for name, idx in groups if len(idx)],
        'area': float(dx * dy * len(elements)),
    }


def solve_fem(nx: int = 16, ny: int = 8, width: float = 2.0, height: float = 0.5,
              E: float = 200e9, nu: float = 0.3, load: float = -10_000.0,
              problem_type: str = 'cantilever', load_type: str = 'point',
              custom_loads: list | None = None, thickness: float = 1.0,
              density: float = 0.0, self_weight: bool = False) -> dict:

    nodes, all_elems = create_mesh(nx, ny, width, height)
    n_nodes = len(nodes)
    n_dof = 2 * n_nodes
    D = _D(E, nu)

    mask = _active_elements(problem_type, all_elems, nodes, width, height)
    elements = all_elems[mask]

    K = lil_matrix((n_dof, n_dof))
    for elem in elements:
        ke = _ke(nodes[elem], D, thickness)
        dofs = [2 * n + d for n in elem for d in range(2)]
        for i, di in enumerate(dofs):
            for j, dj in enumerate(dofs):
                K[di, dj] += ke[i, j]
    K = K.tocsr()

    constrained, F = _setup_bc_load(problem_type, nodes, elements, n_dof, width, height, load,
                                     load_type, custom_loads)
    if self_weight:
        F += _weight(nodes, elements, density, thickness)
    free = [i for i in range(n_dof) if i not in set(constrained)]

    U = np.zeros(n_dof)
    if free:
        U[free] = spsolve(K[np.ix_(free, free)], F[free])

    elem_vm, elem_stress, elem_strain_mag = [], [], []
    for elem in elements:
        u_e = np.array([U[2 * n + d] for n in elem for d in range(2)])
        B, _ = _B_detJ(nodes[elem], 0.0, 0.0)
        eps = B @ u_e
        ex, ey, gxy = float(eps[0]), float(eps[1]), float(eps[2])
        elem_strain_mag.append(float(np.sqrt(ex ** 2 + ey ** 2 + gxy ** 2)))
        s = D @ eps
        sx, sy, txy = float(s[0]), float(s[1]), float(s[2])
        elem_stress.append([sx, sy, txy])
        elem_vm.append(float(np.sqrt(sx ** 2 - sx * sy + sy ** 2 + 3 * txy ** 2)))

    # Node-averaged von Mises (smoother than centroid)
    node_vm_acc = np.zeros(n_nodes)
    node_cnt    = np.zeros(n_nodes)
    for i, elem in enumerate(elements):
        for n in elem:
            node_vm_acc[n] += elem_vm[i]
            node_cnt[n] += 1
    safe_cnt = np.where(node_cnt > 0, node_cnt, 1.0)
    node_vm = np.where(node_cnt > 0, node_vm_acc / safe_cnt, 0.0)

    displacements = [[float(U[2 * i]), float(U[2 * i + 1])] for i in range(n_nodes)]

    # Locate max-displacement and max-stress nodes for annotations
    U_mag = np.hypot(U[0::2], U[1::2])
    max_disp = float(np.max(U_mag))
    if max_disp > 0:
        max_disp_node_idx = int(np.argmax(U_mag))
        max_vm_node_idx   = int(np.argmax(node_vm))
    else:
        max_disp_node_idx = -1
        max_vm_node_idx   = -1

    result = {
        'nx': nx,
        'ny': ny,
        'nodes': nodes.tolist(),
        'elements': elements.tolist(),
        'displacements': displacements,
        'von_mises': elem_vm,
        'node_vm': node_vm.tolist(),
        'stresses': elem_stress,
        'strain_mag': elem_strain_mag,
        'max_displacement': max_disp,
        'max_von_mises': float(max(elem_vm)) if elem_vm else 0.0,
        'max_disp_node_idx': max_disp_node_idx,
        'max_vm_node_idx':   max_vm_node_idx,
        'problem_type': problem_type,
        'load_type': load_type,
        **_preset_extras(problem_type, nodes, elements, constrained, K, U, F, elem_stress, width, thickness),
    }
    if problem_type == 'plate_hole':
        result['hole'] = {'cx': width / 2, 'cy': height / 2, 'r': min(width, height) * 0.22}
    if problem_type == 'beam_hole':
        result['hole'] = {'cx': width / 2, 'cy': height / 2, 'r': height * 0.28}
    return result


def solve_fem_crack_step(
    nx: int = 16, ny: int = 8, width: float = 2.0, height: float = 0.5,
    E: float = 200e9, nu: float = 0.3, load: float = -10_000.0,
    problem_type: str = 'cantilever', load_type: str = 'point',
    excluded_elements: list | None = None, thickness: float = 1.0,
    density: float = 0.0, self_weight: bool = False,
) -> dict:
    """Like solve_fem but removes specified element indices from the stiffness matrix.

    The returned elements array is in the same order as a normal solve — excluded
    elements have zero stress so index consistency with the original mesh is preserved.
    """
    nodes, all_elems = create_mesh(nx, ny, width, height)
    n_nodes = len(nodes)
    n_dof   = 2 * n_nodes
    D = _D(E, nu)

    mask     = _active_elements(problem_type, all_elems, nodes, width, height)
    elements = all_elems[mask]
    dead     = set(excluded_elements or [])

    K = lil_matrix((n_dof, n_dof))
    for i, elem in enumerate(elements):
        if i in dead:
            continue
        ke   = _ke(nodes[elem], D, thickness)
        dofs = [2 * n + d for n in elem for d in range(2)]
        for r, dr in enumerate(dofs):
            for c, dc in enumerate(dofs):
                K[dr, dc] += ke[r, c]
    K = K.tocsr()

    # Only live elements give a node stiffness: a node whose every element has
    # failed must be constrained too, or the system is singular.
    live = np.array([e for i, e in enumerate(elements) if i not in dead], dtype=int).reshape(-1, 4)
    constrained, F = _setup_bc_load(
        problem_type, nodes, live, n_dof, width, height, load, load_type
    )
    loaded_nodes = set((np.nonzero(F)[0] // 2).tolist())
    if self_weight:
        F += _weight(nodes, live, density, thickness)
    free = [i for i in range(n_dof) if i not in set(constrained)]

    U = np.zeros(n_dof)
    if free:
        try:
            U[free] = spsolve(K[np.ix_(free, free)], F[free])
        except Exception:
            U[:] = np.nan

    # A detached piece makes the system singular: NaN or absurdly large
    # displacements. Losing every loaded node means nothing carries the load.
    lost_load    = bool(loaded_nodes) and loaded_nodes.isdisjoint(live.flatten().tolist())
    collapsed    = lost_load or not np.all(np.isfinite(U)) \
        or float(np.max(np.abs(U))) > 10 * max(width, height)
    if collapsed:
        U = np.zeros(n_dof)

    n_elem          = len(elements)
    elem_vm         = [0.0] * n_elem
    elem_stress     = [[0.0, 0.0, 0.0] for _ in range(n_elem)]
    elem_strain_mag = [0.0] * n_elem

    for i, elem in enumerate(elements):
        if i in dead:
            continue
        u_e = np.array([U[2 * n + d] for n in elem for d in range(2)])
        B, _ = _B_detJ(nodes[elem], 0.0, 0.0)
        eps  = B @ u_e
        ex, ey, gxy = float(eps[0]), float(eps[1]), float(eps[2])
        elem_strain_mag[i] = float(np.sqrt(ex ** 2 + ey ** 2 + gxy ** 2))
        s = D @ eps
        sx, sy, txy = float(s[0]), float(s[1]), float(s[2])
        elem_stress[i] = [sx, sy, txy]
        elem_vm[i]     = float(np.sqrt(sx ** 2 - sx * sy + sy ** 2 + 3 * txy ** 2))

    node_vm_acc = np.zeros(n_nodes)
    node_cnt    = np.zeros(n_nodes)
    for i, elem in enumerate(elements):
        if i in dead:
            continue
        for n in elem:
            node_vm_acc[n] += elem_vm[i]
            node_cnt[n]    += 1
    safe_cnt = np.where(node_cnt > 0, node_cnt, 1.0)
    node_vm  = np.where(node_cnt > 0, node_vm_acc / safe_cnt, 0.0)

    displacements = [[float(U[2 * i]), float(U[2 * i + 1])] for i in range(n_nodes)]

    U_mag = np.hypot(U[0::2], U[1::2])
    max_disp = float(np.max(U_mag))
    max_disp_node_idx = int(np.argmax(U_mag)) if max_disp > 0 else -1
    max_vm_node_idx   = int(np.argmax(node_vm)) if max_disp > 0 else -1

    live_vm = [v for i, v in enumerate(elem_vm) if i not in dead]

    result = {
        'nx': nx, 'ny': ny,
        'nodes': nodes.tolist(),
        'elements': elements.tolist(),
        'displacements': displacements,
        'von_mises': elem_vm,
        'node_vm': node_vm.tolist(),
        'stresses': elem_stress,
        'strain_mag': elem_strain_mag,
        'max_displacement': max_disp,
        'max_von_mises': float(max(live_vm)) if live_vm else 0.0,
        'max_disp_node_idx': max_disp_node_idx,
        'max_vm_node_idx':   max_vm_node_idx,
        'problem_type': problem_type,
        'load_type': load_type,
        'collapsed': collapsed,
        **_preset_extras(problem_type, nodes, live if len(live) else elements, constrained, K, U, F,
                         [elem_stress[i] for i in range(n_elem) if i not in dead] if len(live) else elem_stress,
                         width, thickness),
    }
    if problem_type == 'plate_hole':
        result['hole'] = {'cx': width / 2, 'cy': height / 2, 'r': min(width, height) * 0.22}
    if problem_type == 'beam_hole':
        result['hole'] = {'cx': width / 2, 'cy': height / 2, 'r': height * 0.28}
    return result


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


def triangulate_polygon(points, target_n: int = 16, holes: list | None = None):
    """Mesh the inside of a closed polygon, minus round holes given as (x, y, r).

    Nodes are placed along the edges and hole rims, on rings that grow coarser
    away from each hole, and on a regular grid elsewhere. A Delaunay
    triangulation is then trimmed to the triangles that lie in the part.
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
        rims.append(int(np.clip(np.ceil(2 * np.pi * r / min(step, gap)), 32, 160)))

    def hole_gap(p):
        return min((np.hypot(p[0] - x, p[1] - y) - r for x, y, r in holes), default=np.inf)

    boundary_pts = []

    def add_edge(p1, p2):
        length = np.hypot(*(p2 - p1))
        finest = min((2 * np.pi * h[2] / n for h, n in zip(holes, rims)), default=step)
        if length > max(hole_gap((p1 + p2) / 2), finest):
            mid = (p1 + p2) / 2
            add_edge(p1, mid); add_edge(mid, p2)
        else:
            boundary_pts.append(p1)

    for i in range(len(poly)):
        p1, p2 = poly[i], poly[(i + 1) % len(poly)]
        n = max(2, int(np.ceil(np.hypot(*(p2 - p1)) / step - 1e-9)))
        for t in range(n):
            add_edge(p1 + (t / n) * (p2 - p1), p1 + ((t + 1) / n) * (p2 - p1))

    def ring(x, y, r, n, turn=0.0):
        a = 2 * np.pi * (np.arange(n) + turn) / n
        return np.column_stack([x + r * np.cos(a), y + r * np.sin(a)])

    accepted = np.vstack([boundary_pts] + [ring(*h, n) for h, n in zip(holes, rims)])

    # Candidate inside points with the spacing wanted there, finest first
    candidates = []
    for (x, y, r), n in zip(holes, rims):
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

    for x, y, space in candidates:
        if hole_gap((x, y)) < 0.4 * space or not _point_in_polygon(x, y, poly):
            continue
        near = min(_edge_distance(x, y, poly) / 0.4, float(np.min(np.hypot(*(accepted - (x, y)).T))) / 0.6)
        if near > space:
            accepted = np.vstack([accepted, (x, y)])

    all_pts = np.unique(accepted.round(decimals=9), axis=0)
    if len(all_pts) < 3:
        raise ValueError('Not enough points to triangulate this shape')
    try:
        tri = Delaunay(all_pts)
    except QhullError:
        raise ValueError('Shape is degenerate — try a larger or less collinear outline')

    finest = min([step] + [2 * np.pi * h[2] / n for h, n in zip(holes, rims)])
    valid = []
    for simplex in tri.simplices:
        a, b, c = all_pts[simplex]
        cx, cy = (a + b + c) / 3.0
        # Rounding can leave hair-thin triangles along slanted edges
        if _triangle_area(a, b, c) < 1e-5 * finest ** 2:
            continue
        if any(np.hypot(cx - x, cy - y) < r * np.cos(np.pi / n) for (x, y, r), n in zip(holes, rims)):
            continue
        if _point_in_polygon(cx, cy, poly):
            valid.append(simplex)

    return all_pts, np.array(valid, dtype=int)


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
                       thickness: float = 1.0, density: float = 0.0, self_weight: bool = False) -> dict:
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
    corners, tris = triangulate_polygon(points, target_n=mesh_density, holes=holes)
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
        U = T @ spsolve((T.T @ K @ T).tocsc(), T.T @ F)
        if not np.all(np.isfinite(U)):
            raise ValueError('This shape could not be solved. Check that its sides do not cross')

    # ── Stress and strain ──
    u_e = U[dofs]
    def strain_at(L):
        return np.einsum('mij,mj->mi', _t6_B(gradL, L), u_e)
    def von_mises(sig):
        sx, sy, txy = sig.T
        return np.sqrt(sx ** 2 - sx * sy + sy ** 2 + 3 * txy ** 2)

    eps = strain_at((1/3, 1/3, 1/3))
    sig = eps @ D
    elem_vm = von_mises(sig)

    # Average the stress components of neighbouring elements at each corner
    acc, cnt = np.zeros((n_corner, 3)), np.zeros(n_corner)
    for k, L in enumerate(((1, 0, 0), (0, 1, 0), (0, 0, 1))):
        np.add.at(acc, conn[:, k], strain_at(L) @ D)
        np.add.at(cnt, conn[:, k], 1)
    node_stress = acc / np.maximum(cnt, 1)[:, None]
    node_vm = von_mises(node_stress)
    R = (K @ U - F).reshape(-1, 2)

    Uc = U[:2 * n_corner].reshape(-1, 2)
    U_mag = np.hypot(*Uc.T)
    moved = float(U_mag.max()) > 0

    return {
        'nx': 0,
        'ny': 0,
        'nodes': corners.tolist(),
        'elements': conn[:, :3].tolist(),
        'dofs': int(2 * used.sum()),
        'displacements': Uc.tolist(),
        'von_mises': elem_vm.tolist(),
        'node_vm': node_vm.tolist(),
        'stresses': sig.tolist(),
        'strain_mag': np.sqrt((eps ** 2).sum(axis=1)).tolist(),
        'max_displacement': float(U_mag.max()),
        'max_von_mises': float(node_vm.max()),
        'max_disp_node_idx': int(U_mag.argmax()) if moved else -1,
        'max_vm_node_idx': int(node_vm.argmax()) if moved else -1,
        'problem_type': 'custom',
        'load_type': 'custom' if custom_loads else 'point',
        'supports': support_out,
        'node_stress': node_stress.tolist(),
        'reactions': [_reaction(nodes, idx, R, kind=s['kind'], index=int(s['index']), type=s['type'])
                      for s, idx in zip(supports, support_nodes) if idx],
        'area': float(area.sum()),
        'holes': [{'cx': x, 'cy': y, 'r': r} for x, y, r in holes],
        'loads': load_out,
    }
