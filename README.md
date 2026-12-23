# FEM Visualizer

A browser-based 2D finite element analysis tool for real-time structural simulation, crack propagation, and stress visualization.

---

## Screenshot

> _Screenshots coming soon_

| Canvas & Mesh | Stress Heatmap | Crack Propagation |
|:---:|:---:|:---:|
| ![canvas placeholder](https://placehold.co/280x180?text=Canvas+%26+Mesh) | ![stress placeholder](https://placehold.co/280x180?text=Stress+Heatmap) | ![crack placeholder](https://placehold.co/280x180?text=Crack+Propagation) |

---

## Features

- **Draw custom shapes** — polygon drawing with automatic meshing into quadratic (6-node) triangles
- **Choose supports and loads** — click edges or corners to fix them, let them slide, or load them; split an edge to use only part of it
- **Real-time stress analysis** — von Mises stress heatmap with smooth D3 contour rendering
- **Simplified fracture test** — place a notch and watch elements over the yield strength fail as the load rises (a visual model, not fracture mechanics)
- **Honest peaks** — stress is read at the nodes and used the same way in every view; peaks at sharp corners or point loads are marked as approximate
- **Method and Validation pages** — what is calculated and how, with textbook cases solved live beside the known answers
- **Units** — millimeters and MPa, meters and Pa, or inches and psi
- **Holes** — cut round holes, set their size, and fix, pin or load them; the mesh gets finer around them
- **Real part details** — thickness, density, mass, pressure loads and the part's own weight
- **More results** — tension, compression, shear, directional stress, movement, and the force at each support
- **Inspect** — animate the bending, or click the part to pin a reading
- **Material presets** — ten common materials with typical stiffness, density and yield strength
- **Export PDF report** — one-click report with mesh, stress plot, and analysis summary via jsPDF
- **Save / load projects** — persist your geometry and results as a portable JSON file

---

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, Vite |
| Visualization | D3.js |
| Backend | Python, FastAPI, Uvicorn |
| Solver | NumPy, SciPy (Q4 bilinear elements for plain beams and the fracture test, T6 quadratic triangles for everything else) |
| PDF export | jsPDF |

---

## Running Locally

### Prerequisites

- Python 3.10+
- Node.js 18+

### Backend

```bash
cd backend
pip install fastapi uvicorn numpy scipy
uvicorn main:app --port 8000
```

The API will be available at `http://localhost:8000`.

Check the solver against textbook results with `python test_models.py` and `python test_custom_shape.py`. Check the drawing math with `npm test` in `frontend`.

### Frontend

```bash
cd frontend
npm install
npm run dev
```

The app will open at `http://localhost:3000`.

---

## Hosting

The `Dockerfile` builds the page and runs it together with the solver on one port. `render.yaml` sets this up on [Render](https://render.com)'s free plan: choose **New → Blueprint** and pick this repository.

---

## Future Features

- [ ] 3D FEM support (hexahedral elements)
- [ ] Dynamic / time-domain loading
- [ ] Thermal stress coupling
- [ ] Mesh refinement controls (h-adaptivity)
- [ ] Multi-material regions within a single model
- [ ] Cloud save with shareable project links
- [ ] Animated load stepping for all preset problem types

---

## License

MIT
