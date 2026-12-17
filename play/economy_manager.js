/**
 * economy_manager.js — Economía de Llaves, Gemas, Packs Temáticos y Protector de Racha
 * Gazapo Mobile Game
 *
 * Características:
 *  - FASE 1: Packs Temáticos (Cine, Deportes, Historia, Ciencia Ficción, Vida Cotidiana)
 *    con fallback automático determinista y economía de Llaves (1 Llave/vídeo, HOY gratis).
 *  - FASE 2: Protector de Racha (StreakFreeze) para brecha exacta de 1 día (racha >= 2),
 *    con congelador, anuncio bonificado (cooldown 7 días) o reinicio voluntario.
 *  - FASE 3: Utilidad real para Gemas (Llaves, Congeladores, Marcos 'Ojo Dorado' y 'Cazador Maestro'),
 *    inventario integrado y UserProgressSnapshot + ProgressMerger para Firestore.
 *  - Compatibilidad estricta: CERO '?.' y CERO '??' (Chrome 79 / Safari 12).
 */

(function(root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    var exp = factory();
    root.EconomyManager = exp.EconomyManager;
    root.ThematicPacks = exp.ThematicPacks;
    root.RemoteConfigBridge = exp.RemoteConfigBridge;
    root.UserProgressSnapshot = exp.UserProgressSnapshot;
    root.ProgressMerger = exp.ProgressMerger;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  // ============================================================================
  // 1. FIREBASE REMOTE CONFIG BRIDGE (FASE 1)
  // ============================================================================

  var RemoteConfigBridge = {
    _cache: {},
    KEY_ARCHIVE_KEYS_PER_AD: "rewarded_archive_unlocks_per_ad",
    DEFAULT_ARCHIVE_KEYS_PER_AD: 2,

    getNumber: function(key, fallback) {
      if (this._cache && typeof this._cache[key] === "number") {
        return this._cache[key];
      }
      try {
        if (typeof localStorage !== "undefined") {
          var val = localStorage.getItem("gazapo-rc-" + key);
          if (val !== null) {
            var n = parseFloat(val);
            if (!isNaN(n)) return n;
          }
        }
      } catch (_) {}
      return (typeof fallback === "number") ? fallback : this.DEFAULT_ARCHIVE_KEYS_PER_AD;
    },

    setOverride: function(key, numVal) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("gazapo-rc-" + key, String(numVal));
        }
      } catch (_) {}
      this._cache[key] = numVal;
    },

    getArchiveKeysPerAd: function() {
      return this.getNumber(this.KEY_ARCHIVE_KEYS_PER_AD, this.DEFAULT_ARCHIVE_KEYS_PER_AD);
    }
  };

  // ============================================================================
  // 2. PACKS TEMÁTICOS Y CATEGORIZACIÓN (FASE 1)
  // ============================================================================

  var ThematicPacks = {
    PACKS: [
      {
        id: "cine",
        titleEs: "🎬 Cine",
        titleEn: "🎬 Cinema",
        icon: "🎬",
        keywords: ["cine", "pelicula", "peliculas", "film", "movie", "hollywood", "actor", "actores", "animacion", "humor", "ficcion", "teatro"]
      },
      {
        id: "deportes",
        titleEs: "⚽ Deportes",
        titleEn: "⚽ Sports",
        icon: "⚽",
        keywords: ["deportes", "deporte", "futbol", "soccer", "baloncesto", "tenis", "sport", "carrera", "carreras", "atletismo", "motor", "fitness"]
      },
      {
        id: "historia",
        titleEs: "🏛️ Historia",
        titleEn: "🏛️ History",
        icon: "🏛️",
        keywords: ["historia", "romano", "romanos", "antiguo", "medieval", "guerra", "imperio", "mitologia", "pintura", "arquitectura", "clasico", "history"]
      },
      {
        id: "ciencia_ficcion",
        titleEs: "🚀 Ciencia Ficción",
        titleEn: "🚀 Sci-Fi",
        icon: "🚀",
        keywords: ["ciencia ficcion", "sci-fi", "scifi", "espacio", "astronauta", "robot", "futuro", "tecnologia", "extraterrestre", "alien", "androide"]
      },
      {
        id: "vida_cotidiana",
        titleEs: "☕ Vida Cotidiana",
        titleEn: "☕ Daily Life",
        icon: "☕",
        keywords: ["vida cotidiana", "cotidiano", "cocina", "ciudad", "casa", "familia", "animales", "naturaleza", "oceano", "perros", "gatos", "macro", "actualidad"]
      }
    ],

    getPackForVideo: function(video) {
      if (!video) return this.PACKS[0];
      var tags = (video.tags && Array.isArray(video.tags)) ? video.tags : [];
      var normalizedTags = [];
      for (var t = 0; t < tags.length; t++) {
        if (tags[t]) normalizedTags.push(String(tags[t]).toLowerCase().trim());
      }
      var fullText = " " + (normalizedTags.join(" ") + " " + (video.titulo || "") + " " + (video.gazapoCorto || "") + " " + (video.id || "")).toLowerCase() + " ";

      for (var i = 0; i < this.PACKS.length; i++) {
        var pack = this.PACKS[i];
        for (var k = 0; k < pack.keywords.length; k++) {
          var kw = pack.keywords[k];
          // 1. Coincidencia exacta con un tag
          if (normalizedTags.indexOf(kw) !== -1) {
            return pack;
          }
          // 2. Coincidencia como palabra completa en el texto (evita falsos positivos como "ia" dentro de "cocina")
          var pattern = new RegExp("(?:^|[^a-záéíóúñ0-9])" + kw + "(?:$|[^a-záéíóúñ0-9])", "i");
          if (pattern.test(fullText)) {
            return pack;
          }
        }
      }

      // Fallback determinista por hash del ID (para que ningún vídeo quede sin categoría)
      var hash = 0;
      var str = String(video.id || "gazapo");
      for (var j = 0; j < str.length; j++) {
        hash = (hash + str.charCodeAt(j) * (j + 1)) % this.PACKS.length;
      }
      return this.PACKS[hash];
    },

    categorizeVideos: function(videos) {
      var map = {};
      for (var i = 0; i < this.PACKS.length; i++) {
        map[this.PACKS[i].id] = [];
      }
      var list = Array.isArray(videos) ? videos : [];
      for (var j = 0; j < list.length; j++) {
        var v = list[j];
        if (!v || !v.id) continue;
        var p = this.getPackForVideo(v);
        map[p.id].push(v);
      }
      return map;
    }
  };

  // ============================================================================
  // 3. ECONOMÍA DE LLAVES, CONGELADORES, GEMAS Y MARCOS (FASES 1, 2 Y 3)
  // ============================================================================

  var EconomyManager = {
    STORAGE_KEYS: {
      KEYS: "gazapo-keys",
      FREEZES: "gazapo-streak-freezes",
      FREEZES_USED: "gazapo-streak-freezes-used",
      EQUIPPED_BADGE: "gazapo-equipped-badge",
      OWNED_BADGES: "gazapo-owned-badges",
      LAST_AD_RESCUE: "gazapo-last-ad-streak-rescue",
      GEMS_SPENT: "gazapo-gems-spent",
      GEMS_BONUS: "gazapo-gems-bonus",
      RESCUE_DISMISSED: "gazapo-streak-rescue-dismissed"
    },

    BADGES: {
      NONE: "none",
      OJO_DORADO: "ojo_dorado",
      CAZADOR_MAESTRO: "cazador_maestro"
    },

    PRICES: {
      KEYS_3: { id: "keys_3", gems: 50, keys: 3, type: "keys" },
      FREEZE_1: { id: "freeze_1", gems: 100, freezes: 1, type: "freeze" },
      BADGE_GOLD: { id: "badge_ojo_dorado", gems: 150, badge: "ojo_dorado", type: "badge" },
      BADGE_MASTER: { id: "badge_cazador_maestro", gems: 250, badge: "cazador_maestro", type: "badge" }
    },

    AD_RESCUE_COOLDOWN_MS: 7 * 864e5, // 7 días en milisegundos

    // --- LLAVES DE ARCHIVO ---
    getKeys: function() {
      try {
        if (typeof localStorage === "undefined") return 2;
        var val = localStorage.getItem(this.STORAGE_KEYS.KEYS);
        if (val === null) {
          // 2 llaves de regalo inicial de bienvenida
          localStorage.setItem(this.STORAGE_KEYS.KEYS, "2");
          return 2;
        }
        var n = parseInt(val, 10);
        return (!isNaN(n) && n >= 0) ? n : 0;
      } catch (_) { return 2; }
    },

    addKeys: function(count) {
      var n = Math.max(0, parseInt(count, 10) || 0);
      var current = this.getKeys();
      var total = current + n;
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.KEYS, String(total));
        }
      } catch (_) {}
      return total;
    },

    consumeKey: function(count) {
      var needed = (typeof count === "number" && count > 0) ? count : 1;
      var current = this.getKeys();
      if (current < needed) return false;
      var total = current - needed;
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.KEYS, String(total));
        }
      } catch (_) {}
      return true;
    },

    // --- CONGELADORES DE RACHA ---
    getFreezes: function() {
      try {
        if (typeof localStorage === "undefined") return 0;
        var val = localStorage.getItem(this.STORAGE_KEYS.FREEZES);
        var n = parseInt(val, 10);
        return (!isNaN(n) && n >= 0) ? n : 0;
      } catch (_) { return 0; }
    },

    addFreezes: function(count) {
      var n = Math.max(0, parseInt(count, 10) || 0);
      var current = this.getFreezes();
      var total = current + n;
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.FREEZES, String(total));
        }
      } catch (_) {}
      return total;
    },

    consumeFreeze: function(gapDate) {
      var current = this.getFreezes();
      if (current < 1) return false;
      this.addFreezes(-1);
      if (gapDate) {
        this.applyStreakFreeze(gapDate);
      }
      return true;
    },

    getStreakFreezesUsed: function() {
      try {
        if (typeof localStorage === "undefined") return [];
        var raw = localStorage.getItem(this.STORAGE_KEYS.FREEZES_USED);
        if (!raw) return [];
        var arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr : [];
      } catch (_) { return []; }
    },

    applyStreakFreeze: function(gapDate) {
      if (!gapDate || typeof gapDate !== "string") return false;
      var used = this.getStreakFreezesUsed();
      if (used.indexOf(gapDate) === -1) {
        used.push(gapDate);
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(this.STORAGE_KEYS.FREEZES_USED, JSON.stringify(used));
          }
        } catch (_) {}
      }
      return true;
    },

    isDateFrozen: function(dateStr) {
      if (!dateStr) return false;
      var used = this.getStreakFreezesUsed();
      return used.indexOf(dateStr) !== -1;
    },

    // --- RESCATE POR ANUNCIO Y COOLDOWN ---
    canAdRescue: function() {
      try {
        if (typeof localStorage === "undefined") return true;
        var raw = localStorage.getItem(this.STORAGE_KEYS.LAST_AD_RESCUE);
        if (!raw) return true;
        var lastTs = parseInt(raw, 10);
        if (isNaN(lastTs) || lastTs <= 0) return true;
        var diff = Date.now() - lastTs;
        return diff >= this.AD_RESCUE_COOLDOWN_MS;
      } catch (_) { return true; }
    },

    getAdRescueDaysRemaining: function() {
      try {
        if (typeof localStorage === "undefined") return 0;
        var raw = localStorage.getItem(this.STORAGE_KEYS.LAST_AD_RESCUE);
        if (!raw) return 0;
        var lastTs = parseInt(raw, 10);
        if (isNaN(lastTs) || lastTs <= 0) return 0;
        var diff = Date.now() - lastTs;
        if (diff >= this.AD_RESCUE_COOLDOWN_MS) return 0;
        var remainingMs = this.AD_RESCUE_COOLDOWN_MS - diff;
        return Math.ceil(remainingMs / 864e5);
      } catch (_) { return 0; }
    },

    recordAdRescue: function(gapDate) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.LAST_AD_RESCUE, String(Date.now()));
        }
      } catch (_) {}
      if (gapDate) {
        this.applyStreakFreeze(gapDate);
      }
      return true;
    },

    // --- MARCOS E INSIGNIAS DE PERFIL ---
    getEquippedBadge: function() {
      try {
        if (typeof localStorage === "undefined") return this.BADGES.NONE;
        return localStorage.getItem(this.STORAGE_KEYS.EQUIPPED_BADGE) || this.BADGES.NONE;
      } catch (_) { return this.BADGES.NONE; }
    },

    setEquippedBadge: function(badgeId) {
      var target = badgeId || this.BADGES.NONE;
      var owned = this.getOwnedBadges();
      if (target !== this.BADGES.NONE && owned.indexOf(target) === -1) {
        return false;
      }
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.EQUIPPED_BADGE, target);
        }
      } catch (_) {}
      return true;
    },

    getOwnedBadges: function() {
      try {
        if (typeof localStorage === "undefined") return [this.BADGES.NONE];
        var raw = localStorage.getItem(this.STORAGE_KEYS.OWNED_BADGES);
        if (!raw) return [this.BADGES.NONE];
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [this.BADGES.NONE];
        if (arr.indexOf(this.BADGES.NONE) === -1) arr.unshift(this.BADGES.NONE);
        return arr;
      } catch (_) { return [this.BADGES.NONE]; }
    },

    unlockBadge: function(badgeId) {
      if (!badgeId || badgeId === this.BADGES.NONE) return;
      var owned = this.getOwnedBadges();
      if (owned.indexOf(badgeId) === -1) {
        owned.push(badgeId);
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(this.STORAGE_KEYS.OWNED_BADGES, JSON.stringify(owned));
          }
        } catch (_) {}
      }
    },

    // --- SALDO Y GASTO DE GEMAS ---
    getSpentGems: function() {
      try {
        if (typeof localStorage === "undefined") return 0;
        var raw = localStorage.getItem(this.STORAGE_KEYS.GEMS_SPENT);
        var n = parseInt(raw, 10);
        return (!isNaN(n) && n >= 0) ? n : 0;
      } catch (_) { return 0; }
    },

    getBonusGems: function() {
      try {
        if (typeof localStorage === "undefined") return 0;
        var raw = localStorage.getItem(this.STORAGE_KEYS.GEMS_BONUS);
        var n = parseInt(raw, 10);
        return (!isNaN(n) && n >= 0) ? n : 0;
      } catch (_) { return 0; }
    },

    getGems: function(earnedTotal) {
      var earned = (typeof earnedTotal === "number" && earnedTotal >= 0) ? earnedTotal : 0;
      var bonus = this.getBonusGems();
      var spent = this.getSpentGems();
      return Math.max(0, earned + bonus - spent);
    },

    spendGems: function(cost) {
      var c = Math.max(0, parseInt(cost, 10) || 0);
      var currentSpent = this.getSpentGems();
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(this.STORAGE_KEYS.GEMS_SPENT, String(currentSpent + c));
        }
      } catch (_) {}
    },

    buyItem: function(itemId, earnedTotal) {
      var price = this.PRICES[itemId] || null;
      if (!price) {
        // Buscar por id de precio
        for (var k in this.PRICES) {
          if (this.PRICES[k].id === itemId) {
            price = this.PRICES[k];
            break;
          }
        }
      }
      if (!price) return { ok: false, error: "item_not_found" };

      var availableGems = this.getGems(earnedTotal);
      if (availableGems < price.gems) {
        return { ok: false, error: "insufficient_gems", needed: price.gems, current: availableGems };
      }

      // Deduct gems
      this.spendGems(price.gems);

      if (price.type === "keys") {
        this.addKeys(price.keys);
      } else if (price.type === "freeze") {
        this.addFreezes(price.freezes);
      } else if (price.type === "badge") {
        this.unlockBadge(price.badge);
        this.setEquippedBadge(price.badge);
      }

      return {
        ok: true,
        item: price,
        remainingGems: this.getGems(earnedTotal)
      };
    }
  };

  // ============================================================================
  // 4. MOTOR DE DETECCIÓN Y CÁLCULO DE RACHA CON PROTECTOR (FASE 2)
  // ============================================================================

  var StreakCalculation = {
    /**
     * computeStreak: calcula la racha teniendo en cuenta las fechas protegidas (congeladas).
     * @param {Object} records - diccionario de partidas jugadas { id: { w: true, winAt: "...", ... } }
     * @param {string} today - fecha de hoy en formato YYYY-MM-DD
     * @param {number} prevMax - máxima racha registrada
     * @param {Array|Set} streakFreezes - lista de fechas congeladas YYYY-MM-DD
     */
    computeStreak: function(records, today, prevMax, streakFreezes) {
      var winDates = new Set();
      if (records && typeof records === "object") {
        for (var id in records) {
          var g = records[id];
          if (!g || !g.w || g.isArchive) continue;
          var hasWinAt = Object.prototype.hasOwnProperty.call(g, "winAt");
          var pk = String(hasWinAt ? (g.winAt || "") : (g.playedAt || g.date || "")).slice(0, 10);
          if (pk && /^\d{4}-\d{2}-\d{2}$/.test(pk)) winDates.add(pk);
        }
      }

      var result = function(s) {
        return { racha: s, maxRacha: Math.max(Number(prevMax) || 0, s) };
      };

      var dayMs = 864e5;
      var toMs = function(k) {
        var p = String(k).split("-").map(Number);
        return Date.UTC(p[0], p[1] - 1, p[2]);
      };
      var toKey = function(ms) {
        var d = new Date(ms);
        return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
      };

      var safeToday = (today && /^\d{4}-\d{2}-\d{2}$/.test(String(today))) ? String(today) : toKey(Date.now());
      var cursor = toMs(safeToday);
      if (!isFinite(cursor)) return result(0);

      var freezesSet = new Set();
      if (streakFreezes) {
        if (Array.isArray(streakFreezes)) {
          streakFreezes.forEach(function(f) { freezesSet.add(f); });
        } else if (streakFreezes instanceof Set) {
          streakFreezes.forEach(function(f) { freezesSet.add(f); });
        }
      }

      if (!winDates.has(safeToday)) {
        cursor -= dayMs;
        var yKey = toKey(cursor);
        if (!winDates.has(yKey) && !freezesSet.has(yKey)) {
          return result(0);
        }
      }

      var streak = 0;
      while (cursor >= 0) {
        var currentKey = toKey(cursor);
        var isWin = winDates.has(currentKey);
        var isFrozen = freezesSet.has(currentKey);

        if (isWin) {
          streak++;
          cursor -= dayMs;
        } else if (isFrozen) {
          // Día protegido por congelador: puentea la racha sin sumar puntos de victoria ficticios
          cursor -= dayMs;
        } else {
          break;
        }
      }

      return result(streak);
    },

    /**
     * detectRescuableGap: detecta si existe una brecha exacta de 1 día (ayer no jugado)
     * para un usuario con racha previa >= 2 días.
     */
    detectRescuableGap: function(records, today, streakFreezes) {
      var winDates = new Set();
      if (records && typeof records === "object") {
        for (var id in records) {
          var g = records[id];
          if (!g || !g.w || g.isArchive) continue;
          var hasWinAt = Object.prototype.hasOwnProperty.call(g, "winAt");
          var pk = String(hasWinAt ? (g.winAt || "") : (g.playedAt || g.date || "")).slice(0, 10);
          if (pk && /^\d{4}-\d{2}-\d{2}$/.test(pk)) winDates.add(pk);
        }
      }

      var dayMs = 864e5;
      var toMs = function(k) {
        var p = String(k).split("-").map(Number);
        return Date.UTC(p[0], p[1] - 1, p[2]);
      };
      var toKey = function(ms) {
        var d = new Date(ms);
        return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
      };

      var safeToday = (today && /^\d{4}-\d{2}-\d{2}$/.test(String(today))) ? String(today) : toKey(Date.now());
      var cursor = toMs(safeToday);
      if (!isFinite(cursor)) return { canRescue: false };

      var freezesSet = new Set();
      if (streakFreezes) {
        if (Array.isArray(streakFreezes)) {
          streakFreezes.forEach(function(f) { freezesSet.add(f); });
        } else if (streakFreezes instanceof Set) {
          streakFreezes.forEach(function(f) { freezesSet.add(f); });
        }
      }

      var yesterdayKey = toKey(cursor - dayMs);
      var twoDaysAgoKey = toKey(cursor - (2 * dayMs));

      // Si ayer ya fue ganado o ya está congelado, NO hay brecha que rescatar
      if (winDates.has(yesterdayKey) || freezesSet.has(yesterdayKey)) {
        return { canRescue: false };
      }

      // Si hace 2 días TAMPOCO se ganó ni estuvo congelado, la brecha es de 2+ días (irreparable)
      if (!winDates.has(twoDaysAgoKey) && !freezesSet.has(twoDaysAgoKey)) {
        return { canRescue: false };
      }

      // Calcular la racha acumulada inmediatamente antes del día perdido
      var checkCursor = cursor - (2 * dayMs);
      var priorStreak = 0;
      while (checkCursor >= 0) {
        var k = toKey(checkCursor);
        if (winDates.has(k)) {
          priorStreak++;
          checkCursor -= dayMs;
        } else if (freezesSet.has(k)) {
          checkCursor -= dayMs;
        } else {
          break;
        }
      }

      // Solo rescatable si la racha previa era de al menos 2 días
      if (priorStreak < 2) {
        return { canRescue: false, priorStreak: priorStreak };
      }

      return {
        canRescue: true,
        gapDate: yesterdayKey,
        atRiskStreak: priorStreak
      };
    }
  };

  // ============================================================================
  // 5. USER PROGRESS SNAPSHOT & PROGRESS MERGER (FASE 3)
  // ============================================================================

  var UserProgressSnapshot = {
    SCHEMA_VERSION: 1,

    create: function(opts) {
      var o = opts || {};
      return {
        schemaVersion: this.SCHEMA_VERSION,
        updatedAt: o.updatedAt || Date.now(),
        profile: {
          userId: o.userId || "",
          displayName: o.displayName || "Cazador",
          avatar: o.avatar || "👤",
          avatarBg: (typeof o.avatarBg === "number") ? o.avatarBg : 0,
          hasNoAds: !!o.hasNoAds,
          lang: o.lang || "es"
        },
        economy: {
          keys: (typeof o.keys === "number") ? o.keys : EconomyManager.getKeys(),
          freezes: (typeof o.freezes === "number") ? o.freezes : EconomyManager.getFreezes(),
          equippedBadge: o.equippedBadge || EconomyManager.getEquippedBadge(),
          ownedBadges: o.ownedBadges || EconomyManager.getOwnedBadges(),
          spentGems: (typeof o.spentGems === "number") ? o.spentGems : EconomyManager.getSpentGems(),
          streakFreezesUsed: o.streakFreezesUsed || EconomyManager.getStreakFreezesUsed()
        },
        gameplay: {
          gems: (typeof o.gems === "number") ? o.gems : 0,
          racha: (typeof o.racha === "number") ? o.racha : 0,
          maxRacha: (typeof o.maxRacha === "number") ? o.maxRacha : 0,
          unlockedIds: o.unlockedIds || []
        },
        jugados: o.jugados || {}
      };
    }
  };

  var ProgressMerger = {
    merge: function(localSnap, remoteSnap) {
      if (!localSnap && !remoteSnap) return UserProgressSnapshot.create();
      if (!localSnap) return remoteSnap;
      if (!remoteSnap) return localSnap;

      var locEcon = localSnap.economy || {};
      var remEcon = remoteSnap.economy || {};
      var locGame = localSnap.gameplay || {};
      var remGame = remoteSnap.gameplay || {};

      // Unión segura de badges
      var ownedBadgesSet = new Set();
      (locEcon.ownedBadges || []).forEach(function(b) { ownedBadgesSet.add(b); });
      (remEcon.ownedBadges || []).forEach(function(b) { ownedBadgesSet.add(b); });
      var mergedBadges = Array.from(ownedBadgesSet);

      // Unión segura de fechas congeladas
      var freezesUsedSet = new Set();
      (locEcon.streakFreezesUsed || []).forEach(function(d) { freezesUsedSet.add(d); });
      (remEcon.streakFreezesUsed || []).forEach(function(d) { freezesUsedSet.add(d); });
      var mergedFreezesUsed = Array.from(freezesUsedSet);

      // Unión segura de IDs desbloqueados
      var unlockedIdsSet = new Set();
      (locGame.unlockedIds || []).forEach(function(id) { unlockedIdsSet.add(id); });
      (remGame.unlockedIds || []).forEach(function(id) { unlockedIdsSet.add(id); });
      var mergedUnlockedIds = Array.from(unlockedIdsSet);

      // Fusión de partidas jugadas: siempre conserva el mejor resultado
      var mergedJugados = {};
      var locJug = localSnap.jugados || {};
      var remJug = remoteSnap.jugados || {};

      for (var k1 in locJug) { mergedJugados[k1] = locJug[k1]; }
      for (var k2 in remJug) {
        var rRec = remJug[k2];
        var lRec = mergedJugados[k2];
        if (!lRec) {
          mergedJugados[k2] = rRec;
        } else {
          var rWon = !!(rRec && rRec.w);
          var lWon = !!(lRec && lRec.w);
          if (rWon && !lWon) {
            mergedJugados[k2] = rRec;
          } else if (rWon && lWon) {
            var rStars = (rRec.stars != null) ? rRec.stars : 5;
            var lStars = (lRec.stars != null) ? lRec.stars : 5;
            if (rStars > lStars) {
              mergedJugados[k2] = rRec;
            } else if (rStars === lStars && rRec.s != null && (lRec.s == null || rRec.s < lRec.s)) {
              mergedJugados[k2] = rRec;
            }
          }
        }
      }

      var remoteIsNewer = (remoteSnap.updatedAt || 0) > (localSnap.updatedAt || 0);

      return {
        schemaVersion: UserProgressSnapshot.SCHEMA_VERSION,
        updatedAt: Math.max(localSnap.updatedAt || 0, remoteSnap.updatedAt || 0),
        profile: {
          userId: localSnap.profile && localSnap.profile.userId ? localSnap.profile.userId : (remoteSnap.profile && remoteSnap.profile.userId ? remoteSnap.profile.userId : ""),
          displayName: remoteIsNewer && remoteSnap.profile && remoteSnap.profile.displayName ? remoteSnap.profile.displayName : (localSnap.profile && localSnap.profile.displayName ? localSnap.profile.displayName : "Cazador"),
          avatar: remoteIsNewer && remoteSnap.profile && remoteSnap.profile.avatar ? remoteSnap.profile.avatar : (localSnap.profile && localSnap.profile.avatar ? localSnap.profile.avatar : "👤"),
          avatarBg: remoteIsNewer && remoteSnap.profile && remoteSnap.profile.avatarBg != null ? remoteSnap.profile.avatarBg : (localSnap.profile && localSnap.profile.avatarBg != null ? localSnap.profile.avatarBg : 0),
          hasNoAds: !!((localSnap.profile && localSnap.profile.hasNoAds) || (remoteSnap.profile && remoteSnap.profile.hasNoAds)),
          lang: (localSnap.profile && localSnap.profile.lang) ? localSnap.profile.lang : "es"
        },
        economy: {
          keys: Math.max(locEcon.keys || 0, remEcon.keys || 0),
          freezes: Math.max(locEcon.freezes || 0, remEcon.freezes || 0),
          equippedBadge: remoteIsNewer && remEcon.equippedBadge ? remEcon.equippedBadge : (locEcon.equippedBadge || "none"),
          ownedBadges: mergedBadges,
          spentGems: Math.max(locEcon.spentGems || 0, remEcon.spentGems || 0),
          streakFreezesUsed: mergedFreezesUsed
        },
        gameplay: {
          gems: Math.max(locGame.gems || 0, remGame.gems || 0),
          racha: Math.max(locGame.racha || 0, remGame.racha || 0),
          maxRacha: Math.max(locGame.maxRacha || 0, remGame.maxRacha || 0),
          unlockedIds: mergedUnlockedIds
        },
        jugados: mergedJugados
      };
    }
  };

  return {
    RemoteConfigBridge: RemoteConfigBridge,
    ThematicPacks: ThematicPacks,
    EconomyManager: EconomyManager,
    StreakCalculation: StreakCalculation,
    UserProgressSnapshot: UserProgressSnapshot,
    ProgressMerger: ProgressMerger
  };
});
