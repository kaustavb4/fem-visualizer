import os
from threading import BoundedSemaphore
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from fem import solve_fem, solve_custom_shape, solve_fem_crack_step

app = FastAPI(title='FEM Visualizer API')
app.add_middleware(
    CORSMiddleware, allow_origins=['*'], allow_methods=['*'], allow_headers=['*'],
)
app.add_middleware(GZipMiddleware, minimum_size=2000)

# A public server is small and shared: solve a couple of parts at a time, and
# turn away drawings far larger than anyone would click together by hand.
solving = BoundedSemaphore(2)
MAX_CORNERS, MAX_HOLES = 100, 20


class CustomLoad(BaseModel):
    node: int
    fx: float = 0.0
    fy: float = 0.0


class FEMParams(BaseModel):
    nx: int = Field(16, ge=1, le=80)
    ny: int = Field(8, ge=1, le=40)
    width: float = Field(2.0, gt=0)
    height: float = Field(0.5, gt=0)
    E: float = Field(200e9, gt=0)
    nu: float = Field(0.3, gt=0, lt=0.5)
    load: float = -10_000.0
    problem_type: str = 'cantilever'
    load_type: str = 'point'
    custom_loads: list[CustomLoad] = Field([], max_length=5000)
    thickness: float = Field(1.0, gt=0)
    density: float = Field(0.0, ge=0)
    self_weight: bool = False


@app.post('/solve')
def solve(params: FEMParams):
    try:
        with solving:
            return solve_fem(**params.model_dump())
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class ShapeSupport(BaseModel):
    kind: Literal['edge', 'corner', 'hole']
    index: int
    type: Literal['fixed', 'sliding']


class ShapeLoad(BaseModel):
    kind: Literal['edge', 'corner', 'hole']
    index: int
    fx: float = 0.0
    fy: float = 0.0
    push: float | None = None


class CustomShapeParams(BaseModel):
    points: list[list[float]]
    supports: list[ShapeSupport] = Field([], max_length=300)
    loads: list[ShapeLoad] = Field([], max_length=300)
    holes: list[tuple[float, float, float]] = []
    thickness: float = Field(1.0, gt=0)
    density: float = Field(0.0, ge=0)
    self_weight: bool = False
    E: float = Field(200e9, gt=0)
    nu: float = Field(0.3, gt=0, lt=0.5)
    mesh_density: int = Field(16, ge=4, le=40)
    custom_loads: list[CustomLoad] = Field([], max_length=5000)


@app.post('/solve_custom')
def solve_custom(params: CustomShapeParams):
    if len(params.points) > MAX_CORNERS:
        raise HTTPException(status_code=400, detail=f'This shape has too many corners. The limit is {MAX_CORNERS}')
    if len(params.holes) > MAX_HOLES:
        raise HTTPException(status_code=400, detail=f'This part has too many holes. The limit is {MAX_HOLES}')
    try:
        with solving:
            return solve_custom_shape(**params.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class CrackStepParams(BaseModel):
    nx: int = Field(16, ge=1, le=80)
    ny: int = Field(8, ge=1, le=40)
    width: float = Field(2.0, gt=0)
    height: float = Field(0.5, gt=0)
    E: float = Field(200e9, gt=0)
    nu: float = Field(0.3, gt=0, lt=0.5)
    load: float = -10_000.0
    problem_type: str = 'cantilever'
    load_type: str = 'point'
    load_factor: float = Field(1.0, ge=0.0, le=2.0)
    excluded_elements: list[int] = Field([], max_length=3200)
    thickness: float = Field(1.0, gt=0)
    density: float = Field(0.0, ge=0)
    self_weight: bool = False


@app.post('/solve_crack_step')
def solve_crack_step(params: CrackStepParams):
    try:
        with solving:
            return solve_fem_crack_step(
                nx=params.nx, ny=params.ny,
                width=params.width, height=params.height,
                E=params.E, nu=params.nu,
                load=params.load * params.load_factor,
                problem_type=params.problem_type,
                load_type=params.load_type,
                excluded_elements=params.excluded_elements,
                thickness=params.thickness, density=params.density, self_weight=params.self_weight,
            )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get('/health')
def health():
    return {'status': 'ok'}


# When hosted, this server also delivers the built page (last, so it does not
# hide the routes above). In development Vite does that on its own port.
if os.environ.get('STATIC_DIR'):
    app.mount('/', StaticFiles(directory=os.environ['STATIC_DIR'], html=True), name='page')
