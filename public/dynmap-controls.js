/* Read-only controls for the same-origin Dynmap iframe. No renderer or game API is started. */
(function () {
  "use strict";
  if (window.__bcDynmapControls || window.parent === window) return;
  window.__bcDynmapControls = true;

  var origin = window.location.origin;
  var pending = [];
  var lastState = "";
  var bound = null;
  var boundMap = null;
  var lighting = "server";
  var plotsPreference = null;
  var playersPreference = null;
  var lightingHooks = [];
  var stopped = false;
  var names = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
  var reserved = ["__proto__", "constructor", "prototype"];
  var mapEvents = "moveend zoomend layeradd layerremove";
  var dynmapEvents = "worldchanged mapchanged playeradded playerremoved";
  var own = function (object, key) { return !!object && typeof key === "string" && reserved.indexOf(key) < 0 && Object.prototype.hasOwnProperty.call(object, key); };
  var number = function (value) { return typeof value === "number" && Number.isFinite(value); };
  var coordinate = function (value) { return number(value) && Math.abs(value) <= 30000000; };
  var text = function (value, fallback) { return typeof value === "string" ? value.slice(0, 160) : fallback; };

  function dynmap() {
    var dm = window.dynmap;
    return dm && dm.map && dm.world && dm.maptype ? dm : null;
  }
  function world(dm, name) {
    return names.test(name || "") && own(dm.worlds, name) ? dm.worlds[name] : null;
  }
  function layerVisible(dm, layer) {
    return !!layer && typeof dm.map.hasLayer === "function" && dm.map.hasLayer(layer);
  }
  function toggleLayer(dm, layer, visible) {
    if (!layer || typeof dm.map.hasLayer !== "function") return;
    if (layerVisible(dm, layer) !== visible) {
      if (visible) dm.map.addLayer(layer);
      else dm.map.removeLayer(layer);
    }
  }
  function plotSets() {
    var sets = window.dynmapmarkersets || {};
    return Object.keys(sets).filter(function (id) {
      if (!own(sets, id)) return false;
      var set = sets[id];
      return set && set.layergroup && (/^blockcanvas(?:[_.:-]|$)/i.test(id) || /플롯/.test(String(set.label || "")) || Object.keys(set.areas || {}).some(function (key) { return /^bc(?:mkt|own|auc)_/.test(key); }));
    }).map(function (id) { return sets[id]; });
  }
  function applyLayers(dm) {
    if (playersPreference !== null) toggleLayer(dm, dm.playermarkergroup, playersPreference);
    if (plotsPreference !== null) plotSets().forEach(function (set) { toggleLayer(dm, set.layergroup, plotsPreference); });
  }
  function lightingAvailable(dm) {
    return !!dm.maptype.options.nightandday && typeof dm.maptype.getTileInfo === "function";
  }
  function hookLighting(dm) {
    var layer = dm.maptype;
    if (!lightingAvailable(dm) || lightingHooks.some(function (hook) { return hook.layer === layer; })) return false;
    var original = layer.getTileInfo;
    // Dynmap keeps serverday up to date. Override only the tile suffix, leaving that polling state intact.
    var wrapped = function () {
      var info = original.apply(this, arguments);
      if (lighting === "server" || !this.options.nightandday) return info;
      return Object.assign({}, info, { nightday: lighting === "day" ? "_day" : "" });
    };
    layer.getTileInfo = wrapped;
    lightingHooks.push({ layer: layer, original: original, wrapped: wrapped });
    return true;
  }
  function redraw(dm) {
    if (typeof dm.maptype.redraw === "function") dm.maptype.redraw();
  }
  function snapshot(dm) {
    var zoom = dm.map.getZoom();
    var minZoom = typeof dm.map.getMinZoom === "function" ? dm.map.getMinZoom() : dm.maptype.options.minZoom;
    var maxZoom = typeof dm.map.getMaxZoom === "function" ? dm.map.getMaxZoom() : dm.maptype.options.maxZoom;
    var center = dm.world.center || { x: 0, y: 64, z: 0 };
    if (typeof dm.getProjection === "function" && typeof dm.map.getCenter === "function") {
      var projection = dm.getProjection();
      if (projection && typeof projection.fromLatLngToLocation === "function") center = projection.fromLatLngToLocation(dm.map.getCenter(), 64);
    }
    var plots = plotSets();
    var count = plots.length ? 0 : null;
    plots.forEach(function (set) {
      Object.keys(set.areas || {}).forEach(function (id) {
        var area = set.areas[id];
        if (area && (/^bcmkt_/.test(id) || /구매 가능/.test(String(area.label || "")))) count++;
      });
    });
    var available = lightingAvailable(dm);
    return {
      __bc: "dynmap-state",
      world: dm.world.name,
      title: text(dm.world.title, dm.world.name),
      map: dm.maptype.options.name,
      worlds: Object.keys(dm.worlds || {}).filter(function (name) { return !!world(dm, name); }).map(function (name) { return { name: name, title: text(dm.worlds[name].title, name) }; }),
      maps: Object.keys(dm.world.maps || {}).filter(function (name) { return own(dm.world.maps, name) && names.test(name); }).map(function (name) { return { name: name, title: text(dm.world.maps[name].options.title, name) }; }),
      zoom: number(zoom) ? zoom : 0,
      minZoom: number(minZoom) ? minZoom : 0,
      maxZoom: number(maxZoom) ? maxZoom : 8,
      center: { x: coordinate(center.x) ? center.x : 0, y: coordinate(center.y) ? center.y : 64, z: coordinate(center.z) ? center.z : 0 },
      playersAvailable: !!dm.playermarkergroup,
      playersVisible: layerVisible(dm, dm.playermarkergroup),
      plotsAvailable: plots.length > 0,
      plotsVisible: plots.some(function (set) { return layerVisible(dm, set.layergroup); }),
      marketCount: count,
      lighting: available ? lighting : "server",
      lightingAvailable: available,
    };
  }
  function publish(force) {
    var dm = dynmap();
    if (!dm || stopped) return;
    var state = snapshot(dm);
    var signature = JSON.stringify(state);
    if (force || signature !== lastState) {
      lastState = signature;
      window.parent.postMessage(state, origin);
    }
  }
  function changed() {
    var dm = dynmap();
    if (!dm || stopped) return;
    if (hookLighting(dm) && lighting !== "server") redraw(dm);
    applyLayers(dm);
    publish(false);
  }
  function detach() {
    if (boundMap && typeof boundMap.off === "function") boundMap.off(mapEvents, changed);
    if (bound && typeof window.jQuery === "function") window.jQuery(bound).off(dynmapEvents, changed);
    bound = null;
    boundMap = null;
  }
  function attach(dm) {
    if (bound === dm && boundMap === dm.map) return;
    detach();
    bound = dm;
    boundMap = dm.map;
    if (typeof dm.map.on === "function") dm.map.on(mapEvents, changed);
    if (typeof window.jQuery === "function") window.jQuery(dm).on(dynmapEvents, changed);
  }
  function apply(command, dm) {
    var selected;
    switch (command.action) {
      case "zoom":
        if (command.delta === -1 || command.delta === 1) {
          var min = typeof dm.map.getMinZoom === "function" ? dm.map.getMinZoom() : 0;
          var max = typeof dm.map.getMaxZoom === "function" ? dm.map.getMaxZoom() : 8;
          dm.map.setZoom(Math.max(min, Math.min(max, dm.map.getZoom() + command.delta)));
        }
        break;
      case "world":
        selected = world(dm, command.world);
        if (selected && typeof dm.selectWorld === "function") dm.selectWorld(selected);
        break;
      case "map":
        if (names.test(command.map || "") && own(dm.world.maps, command.map) && typeof dm.selectMap === "function") dm.selectMap(dm.world.maps[command.map]);
        break;
      case "goto":
        selected = command.world === undefined ? dm.world : world(dm, command.world);
        if (selected && coordinate(command.x) && coordinate(command.z) && (command.y === undefined || coordinate(command.y)) && typeof dm.panToLocation === "function") {
          dm.panToLocation({ world: selected, x: command.x, y: command.y === undefined ? 64 : command.y, z: command.z });
        }
        break;
      case "spawn":
        selected = command.world === undefined ? dm.world : world(dm, command.world);
        if (selected && typeof dm.panToLocation === "function") {
          var center = selected.center || {};
          dm.panToLocation({ world: selected, x: coordinate(center.x) ? center.x : 0, y: coordinate(center.y) ? center.y : 64, z: coordinate(center.z) ? center.z : 0 });
        }
        break;
      case "players":
        if (typeof command.visible === "boolean") { playersPreference = command.visible; toggleLayer(dm, dm.playermarkergroup, playersPreference); }
        break;
      case "plots":
        if (typeof command.visible === "boolean") { plotsPreference = command.visible; applyLayers(dm); }
        break;
      case "lighting":
        if (["server", "day", "night"].indexOf(command.mode) >= 0 && (command.mode === "server" || lightingAvailable(dm))) {
          lighting = command.mode;
          hookLighting(dm);
          redraw(dm);
        }
        break;
    }
  }
  function tick() {
    if (stopped || document.hidden) return;
    var dm = dynmap();
    if (!dm) return;
    attach(dm);
    if (hookLighting(dm) && lighting !== "server") redraw(dm);
    var queued = pending;
    pending = [];
    queued.forEach(function (command) { apply(command, dm); });
    applyLayers(dm);
    publish(false);
  }
  function receive(event) {
    if (event.origin !== origin || event.source !== window.parent || !event.data || event.data.__bc !== "dynmap-control") return;
    var command = event.data;
    if (["zoom", "world", "map", "goto", "spawn", "players", "plots", "lighting", "request-state"].indexOf(command.action) < 0) return;
    var dm = dynmap();
    if (!dm || document.hidden) {
      if (pending.length < 64 && command.action !== "request-state") pending.push(command);
      return;
    }
    attach(dm);
    hookLighting(dm);
    apply(command, dm);
    publish(command.action === "request-state");
  }
  function stop() {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener("message", receive);
    document.removeEventListener("visibilitychange", tick);
    detach();
    lightingHooks.forEach(function (hook) { if (hook.layer.getTileInfo === hook.wrapped) hook.layer.getTileInfo = hook.original; });
    lightingHooks = [];
    pending = [];
  }
  window.addEventListener("message", receive);
  window.addEventListener("pagehide", function (event) { if (!event.persisted) stop(); });
  document.addEventListener("visibilitychange", tick);
  var timer = setInterval(tick, 1000);
  tick();
}());
