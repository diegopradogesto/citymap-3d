import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CityModel, Level, MeshData } from './core/types';

const LEVELS: Level[] = ['water', 'parks', 'roads', 'land'];
export type Palette = Record<Level, string>;

export class Preview {
  private renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
  private controls: OrbitControls;
  private group = new THREE.Group();
  private materials: Record<Level, THREE.MeshStandardMaterial>;

  constructor(private container: HTMLElement, palette: Palette) {
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    container.append(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);

    const material = (color: string) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.85 });
    this.materials = {
      water: material(palette.water),
      parks: material(palette.parks),
      roads: material(palette.roads),
      land: material(palette.land),
    };

    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(-1, -0.6, 1.6);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b0a4, 1.6), sun, this.group);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener('change', () => this.render());
    new ResizeObserver(() => this.resize()).observe(container);
  }

  show(model: CityModel, width: number, height: number): void {
    this.clear();
    for (const level of LEVELS) {
      this.group.add(new THREE.Mesh(geometryOf(model.levels[level]), this.materials[level]));
    }
    this.group.position.set(-width / 2, -height / 2, 0);
    const distance = Math.max(width, height) * 1.75;
    this.camera.position.set(0, -distance * 0.62, distance * 0.8);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.resize();
  }

  setPalette(palette: Palette): void {
    for (const level of LEVELS) this.materials[level].color.set(palette[level]);
    this.render();
  }

  private clear(): void {
    for (const child of [...this.group.children]) {
      (child as THREE.Mesh).geometry.dispose();
      this.group.remove(child);
    }
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.container;
    if (!clientWidth || !clientHeight) return;
    this.renderer.setSize(clientWidth, clientHeight);
    this.camera.aspect = clientWidth / clientHeight;
    // Keep the whole piece visible on narrow portrait screens too.
    this.camera.fov = this.camera.aspect >= 1 ? 35 : Math.min(75, 35 / this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

function geometryOf(mesh: MeshData): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  return geometry;
}
