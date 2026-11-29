import {
  Viewer,
  ImageryLayer,
  UrlTemplateImageryProvider,
  Credit,
  Cartesian3,
  Color,
  Math as CMath,
  Rectangle,
  HeadingPitchRange,
  BoundingSphere,
  GroundPolylinePrimitive,
  GroundPolylineGeometry,
  GeometryInstance,
  ColorGeometryInstanceAttribute,
  PolylineColorAppearance,
  ClassificationType,
  HeightReference,
  Cesium3DTileset,
  CustomShader,
  LightingModel,
  UniformType,
  Cartesian3 as C3,
  DirectionalLight,
  ShadowMode,
  Ellipsoid,
  defined,
  Matrix4,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { createGsiTerrain } from './geo.js';

export class RunScene {
  constructor(container, theme) {
    this.theme = theme;
    // 背景は地理院の淡色地図。道や川の形が読み取れて、色数が少ない
    const imagery = new UrlTemplateImageryProvider({
      url: 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png',
      maximumLevel: 18,
      credit: new Credit('背景: 国土地理院 淡色地図'),
    });
    const base = new ImageryLayer(imagery);
    // 淡色地図をさらに彩度を落として紙のような下地にする
    base.saturation = 0.35;
    base.brightness = 1.04;
    base.contrast = 0.92;

    this.viewer = new Viewer(container, {
      baseLayer: base,
      terrainProvider: createGsiTerrain(),
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      shadows: false,
      msaaSamples: 4,
    });
    const { scene } = this.viewer;
    scene.skyBox.show = false;
    scene.sun.show = false;
    scene.moon.show = false;
    scene.skyAtmosphere.show = false;
    scene.backgroundColor = Color.fromCssColorString(theme.sky);
    scene.globe.showGroundAtmosphere = false;
    scene.globe.baseColor = Color.fromCssColorString(theme.paper);
    scene.globe.depthTestAgainstTerrain = true;
    scene.globe.maximumScreenSpaceError = 1.5; // 斜めから見たときに地図がぼやけにくくする
    scene.globe.enableLighting = false;
    scene.fog.enabled = true;
    scene.fog.density = 0.0004;
    scene.screenSpaceCameraController.minimumZoomDistance = 60;
    // 建物に陰影がつくよう、南西上方からの固定光にする
    scene.light = new DirectionalLight({ direction: new Cartesian3(0.55, 0.45, -0.7) });

    this.routePrimitive = null;
    this.tilesets = [];
    this.follow = false;

    this.marker = this.viewer.entities.add({
      position: Cartesian3.fromDegrees(0, 0),
      show: false,
      point: {
        pixelSize: 11,
        color: Color.fromCssColorString(theme.paper),
        outlineColor: Color.fromCssColorString(theme.ink),
        outlineWidth: 3,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    this.hoverMarker = this.viewer.entities.add({
      position: Cartesian3.fromDegrees(0, 0),
      show: false,
      point: {
        pixelSize: 7,
        color: Color.fromCssColorString(theme.ink).withAlpha(0.55),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    this.startEnd = [];
  }

  requestRender() {
    this.viewer.scene.requestRender();
  }

  /** コースを、値に応じた色の線で地面に描く */
  setRoute(points, colorOf) {
    const { scene } = this.viewer;
    if (this.routePrimitive) scene.groundPrimitives.remove(this.routePrimitive);

    // 5 点ずつの短い区間に分け、区間ごとに色をつける
    const instances = [];
    const CHUNK = 5;
    for (let i = 0; i < points.length - 1; i += CHUNK) {
      const seg = points.slice(i, Math.min(points.length, i + CHUNK + 1));
      if (seg.length < 2) continue;
      const mid = seg[Math.floor(seg.length / 2)];
      instances.push(
        new GeometryInstance({
          geometry: new GroundPolylineGeometry({
            positions: Cartesian3.fromDegreesArray(seg.flatMap((p) => [p.lon, p.lat])),
            width: 5,
          }),
          attributes: { color: ColorGeometryInstanceAttribute.fromColor(Color.fromCssColorString(colorOf(mid))) },
        }),
      );
    }
    this.routePrimitive = scene.groundPrimitives.add(
      new GroundPolylinePrimitive({
        geometryInstances: instances,
        appearance: new PolylineColorAppearance(),
        classificationType: ClassificationType.TERRAIN,
        asynchronous: true,
      }),
    );
    this.requestRender();
  }

  setStartEnd(a, b) {
    for (const e of this.startEnd) this.viewer.entities.remove(e);
    const mk = (p, text) =>
      this.viewer.entities.add({
        position: Cartesian3.fromDegrees(p.lon, p.lat),
        point: {
          pixelSize: 7,
          color: Color.fromCssColorString(this.theme.ink),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text,
          font: `12px ${this.theme.fontUi}`,
          fillColor: Color.fromCssColorString(this.theme.ink),
          showBackground: true,
          backgroundColor: Color.fromCssColorString(this.theme.paper).withAlpha(0.9),
          backgroundPadding: new Cartesian3(6, 3),
          pixelOffset: new Cartesian3(0, -16),
          heightReference: HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    this.startEnd = [mk(a, 'スタート'), mk(b, 'ゴール')];
  }

  flyToRoute(points, duration = 1.6) {
    const lats = points.map((p) => p.lat);
    const lons = points.map((p) => p.lon);
    const rect = Rectangle.fromDegrees(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats));
    const center = Rectangle.center(rect);
    const c = Cartesian3.fromRadians(center.longitude, center.latitude, 40);
    const corner = Cartesian3.fromRadians(rect.west, rect.south, 40);
    const r = Cartesian3.distance(c, corner);
    // 縦長の画面では横幅が足りなくなるので、そのぶん引いて撮る
    const canvas = this.viewer.scene.canvas;
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const range = (r * 2.1) / Math.min(1, aspect);
    this.viewer.camera.flyToBoundingSphere(new BoundingSphere(c, r), {
      offset: new HeadingPitchRange(CMath.toRadians(-20), CMath.toRadians(-42), range),
      duration,
    });
  }

  async loadBuildings(areas) {
    for (const t of this.tilesets) this.viewer.scene.primitives.remove(t);
    this.tilesets = [];
    // PLATEAU の建物はもともと灰色の材質を持っているので、色を直接置き換え、
    // 光の向きとの角度で明暗だけつける（屋根が明るく、影側の壁が少し沈む）
    const c = Color.fromCssColorString(this.theme.building);
    const shader = new CustomShader({
      lightingModel: LightingModel.UNLIT,
      uniforms: { u_base: { type: UniformType.VEC3, value: new C3(c.red, c.green, c.blue) } },
      fragmentShaderText: `
        void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
          vec3 n = normalize(fsInput.attributes.normalEC);
          vec3 up = normalize(mat3(czm_view) * normalize(fsInput.attributes.positionWC));
          float roof = clamp(dot(n, up), 0.0, 1.0);
          float side = clamp(dot(n, normalize(czm_lightDirectionEC)) * 0.5 + 0.5, 0.0, 1.0);
          material.diffuse = u_base * mix(0.6 + 0.3 * side, 1.0, roof);
        }`,
    });
    const loaded = [];
    for (const a of areas) {
      if (!a.plateau) continue;
      try {
        const ts = await Cesium3DTileset.fromUrl(a.plateau.url, {
          maximumScreenSpaceError: 12,
          shadows: ShadowMode.DISABLED,
        });
        ts.customShader = shader;
        this.viewer.scene.primitives.add(ts);
        this.tilesets.push(ts);
        loaded.push(a);
      } catch (e) {
        console.warn('PLATEAU の読み込みに失敗', a, e);
      }
    }
    this.requestRender();
    return loaded;
  }

  setPosition(p) {
    const pos = Cartesian3.fromDegrees(p.lon, p.lat);
    this.marker.position = pos;
    this.marker.show = true;
    if (this.follow) {
      const cam = this.viewer.camera;
      const h = Ellipsoid.WGS84.cartesianToCartographic(pos);
      const target = Cartesian3.fromRadians(h.longitude, h.latitude, this.groundHeight(h) ?? 40);
      cam.lookAt(target, new HeadingPitchRange(cam.heading, CMath.toRadians(-32), 420));
    }
    this.requestRender();
  }

  groundHeight(carto) {
    const v = this.viewer.scene.globe.getHeight(carto);
    return defined(v) ? v : null;
  }

  setHover(p) {
    if (!p) {
      this.hoverMarker.show = false;
    } else {
      this.hoverMarker.position = Cartesian3.fromDegrees(p.lon, p.lat);
      this.hoverMarker.show = true;
    }
    this.requestRender();
  }

  setFollow(on) {
    this.follow = on;
    if (!on) this.viewer.camera.lookAtTransform(Matrix4.IDENTITY);
  }
}

