import {
  Viewer,
  ImageryLayer,
  Cartesian3,
  Cartesian2,
  HorizontalOrigin,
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
  SunLight,
  JulianDate,
  ShadowMode,
  Ellipsoid,
  defined,
  Matrix4,
} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { createGsiTerrain } from './geo.js';
import { GsiVectorBasemap } from './basemap.js';

export class RunScene {
  constructor(container, theme) {
    this.theme = theme;
    // 背景は地理院のベクトルタイルから道路・川・鉄道などだけを描いたもの（地図記号・文字なし）
    const base = new ImageryLayer(new GsiVectorBasemap(theme));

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
      shadows: true,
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
    // 光は実際の太陽。走った日時に合わせて setTime で動かし、建物の影を地面と建物に落とす
    this.viewer.clock.shouldAnimate = false;
    scene.light = new SunLight();
    const sm = scene.shadowMap;
    sm.softShadows = true;
    // 影の解像度。スマホなどでは軽くする
    sm.size = matchMedia('(pointer: coarse)').matches ? 2048 : 4096;
    sm.darkness = 0.7; // 1 に近いほど影が薄い。地図の白地を沈ませすぎない程度にする
    sm.maximumDistance = 3000;
    // 既定の値では建物の面に細い縞（自分自身の影）が出るので、面から少し離して判定する。
    // 非公開の設定なので、Cesium の版を上げたときは見た目を確かめること
    Object.assign(sm._primitiveBias, { normalOffsetScale: 3.0, depthBias: 0.0006, polygonOffsetFactor: 1.5, polygonOffsetUnits: 8 });
    scene.globe.shadows = ShadowMode.RECEIVE_ONLY;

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

  /** 地図に書き込む小さな注記（点と文字）。地形図の注記のように白地に黒文字だけにする */
  addLabel(p, text, { dot = 6 } = {}) {
    const ink = Color.fromCssColorString(this.theme.ink);
    return this.viewer.entities.add({
      position: Cartesian3.fromDegrees(p.lon, p.lat),
      point: {
        pixelSize: dot,
        color: ink,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text,
        font: `12px ${this.theme.fontUi}`,
        fillColor: ink,
        showBackground: true,
        backgroundColor: Color.fromCssColorString(this.theme.paper),
        backgroundPadding: new Cartesian2(5, 2),
        horizontalOrigin: HorizontalOrigin.LEFT,
        pixelOffset: new Cartesian2(7, -12),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  setStartEnd(a, b) {
    for (const e of this.startEnd) this.viewer.entities.remove(e);
    this.startEnd = [this.addLabel(a, 'スタート'), this.addLabel(b, 'ゴール')];
    this.requestRender();
  }

  setNotes(notes) {
    for (const e of this.notes || []) this.viewer.entities.remove(e);
    this.notes = notes.map((n) => this.addLabel(n, n.text, { dot: 5 }));
    this.requestRender();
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
    const loaded = [];
    for (const a of areas) {
      if (!a.plateau) continue;
      try {
        const ts = await Cesium3DTileset.fromUrl(a.plateau.url, {
          maximumScreenSpaceError: 12,
          shadows: ShadowMode.ENABLED,
        });
        ts.customShader = this.buildingShader(a.plateau.lod === 2);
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

  /**
   * 建物の色。光の向きとの角度で明暗をつける（屋根が明るく、影側の壁が少し沈む）。
   *
   * LOD2 のデータは、主要な建物だけが外壁の写真を持ち、残りは白い材質の LOD1 の箱。
   * 写真はそのままだと暗く黒っぽく見えるので、暗部を持ち上げて地図の色に少し寄せる。
   * 白い箱（と LOD1 だけのデータ）は、写真を使わず決まった色で塗る。
   */
  buildingShader(hasPhotos) {
    const c = Color.fromCssColorString(this.theme.building);
    return new CustomShader({
      lightingModel: LightingModel.UNLIT,
      uniforms: {
        u_base: { type: UniformType.VEC3, value: new Cartesian3(c.red, c.green, c.blue) },
        u_photo: { type: UniformType.FLOAT, value: hasPhotos ? 1 : 0 },
      },
      fragmentShaderText: `
        void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
          vec3 n = normalize(fsInput.attributes.normalEC);
          vec3 up = normalize(mat3(czm_view) * normalize(fsInput.attributes.positionWC));
          float roof = clamp(dot(n, up), 0.0, 1.0);
          float side = clamp(dot(n, normalize(czm_lightDirectionEC)) * 0.5 + 0.5, 0.0, 1.0);
          float shade = mix(0.6 + 0.3 * side, 1.0, roof);

          vec3 tex = material.diffuse;
          float lum = dot(tex, vec3(0.299, 0.587, 0.114));
          vec3 photo = mix(pow(tex, vec3(0.55)), u_base, 0.2) * 1.05;
          // 白い材質（写真のない箱）は 1、写真は 0
          float plain = max(1.0 - u_photo, smoothstep(0.93, 0.99, lum));
          material.diffuse = mix(photo, u_base, plain) * shade;
        }`,
    });
  }

  /** 太陽の位置をこの時刻に合わせる */
  setTime(date) {
    const t = JulianDate.fromDate(date);
    if (JulianDate.equals(t, this.viewer.clock.currentTime)) return;
    this.viewer.clock.currentTime = t;
    this.requestRender();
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

