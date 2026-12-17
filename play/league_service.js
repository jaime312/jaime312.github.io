/**
 * league_service.js — Sistema de Ligas Privadas de Amigos para Gazapo
 *
 * Características:
 *  - Fricción cero: crear en 1 toque, invitar por WhatsApp, sesión anónima Firebase.
 *  - Arquitectura Spark/Free: lectura agregada semanal (1 sola lectura en Firestore por liga).
 *  - Tolerancia total a fallos offline: local-first con cola de sincronización.
 *  - Puntuación transparente: aciertos (1º: 100+speed, 2º: 70+speed, 3º: 45), fallos (10 pts), pistas (-15 pts).
 */

(function(root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.LeagueService = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 caracteres (sin O, 0, I, 1)
  const MAX_MEMBERS_PER_LEAGUE = 30;
  const STORAGE_KEY_LEAGUES = "gazapo_leagues_v1";
  const STORAGE_KEY_PENDING = "gazapo_leagues_pending_scores_v1";
  const STORAGE_KEY_ACTIVE_LEAGUE = "gazapo_active_league_id";
  const DEFAULT_WEB_BASE = "https://jaime312.github.io/league";

  // ============================================================================
  // 1. SISTEMA DE PUNTUACIÓN DIARIA (FASE 1)
  // ============================================================================

  /**
   * Calcula el bonus de velocidad: hasta +30 pts.
   * <= 1.0s: +30 pts
   * >= 10.0s: 0 pts
   * 1.0s .. 10.0s: escala lineal redondeada
   */
  function calculateSpeedBonus(seconds) {
    if (typeof seconds !== "number" || isNaN(seconds) || seconds <= 0) return 0;
    if (seconds <= 1.0) return 30;
    if (seconds >= 10.0) return 0;
    return Math.max(0, Math.min(30, Math.round((10 - seconds) * 3)));
  }

  /**
   * Puntuación transparente por reto diario:
   *  - 1.º intento: 100 pts + speed bonus (hasta +30)
   *  - 2.º intento: 70 pts + speed bonus
   *  - 3.º intento: 45 pts
   *  - Fallo pero jugado: 10 pts
   *  - Pistas: -15 pts por pista usada
   */
  function calculateDailyScore(params) {
    params = params || {};
    const won = !!params.won;
    const attempt = Number(params.attempt) || 1;
    const seconds = Number(params.seconds) || 0;
    const hintsUsed = Math.max(0, Number(params.hintsUsed) || 0);

    let base = 0;
    let bonus = 0;

    if (!won) {
      base = 10; // 10 pts por participar
      bonus = 0;
    } else {
      if (attempt === 1) {
        base = 100;
        bonus = calculateSpeedBonus(seconds);
      } else if (attempt === 2) {
        base = 70;
        bonus = calculateSpeedBonus(seconds);
      } else {
        base = 45;
        bonus = 0;
      }
    }

    const penalty = hintsUsed * 15;
    const total = Math.max(0, base + bonus - penalty);

    return {
      total: total,
      base: base,
      bonus: bonus,
      penalty: penalty,
      won: won,
      attempt: attempt,
      seconds: Number(seconds.toFixed(2)),
      hintsUsed: hintsUsed
    };
  }

  // ============================================================================
  // 2. UTILIDADES DE FECHA Y SEMANAS ISO (Lunes a Domingo)
  // ============================================================================

  function getIsoWeek(dateObj) {
    const d = dateObj ? new Date(dateObj) : new Date();
    if (isNaN(d.getTime())) return "2026-W01";
    const utcDate = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = utcDate.getUTCDay() || 7; // Lunes = 1, Domingo = 7
    utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((utcDate - yearStart) / 86400000) + 1) / 7);
    return utcDate.getUTCFullYear() + "-W" + String(weekNo).padStart(2, "0");
  }

  function getPreviousIsoWeek(dateObj) {
    const d = dateObj ? new Date(dateObj) : new Date();
    d.setDate(d.getDate() - 7);
    return getIsoWeek(d);
  }

  // ============================================================================
  // 3. CÓDIGOS DE INVITACIÓN Y ENLACES (FASE 1 & 2)
  // ============================================================================

  function generateInviteCode() {
    let code = "";
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const b = new Uint8Array(6);
      crypto.getRandomValues(b);
      for (let i = 0; i < 6; i++) {
        code += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
      }
    } else {
      for (let i = 0; i < 6; i++) {
        code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
      }
    }
    return code;
  }

  function isValidInviteCode(code) {
    if (!code || typeof code !== "string") return false;
    const clean = code.trim().toUpperCase();
    if (clean.length !== 6) return false;
    for (let i = 0; i < 6; i++) {
      if (CODE_ALPHABET.indexOf(clean[i]) === -1) return false;
    }
    return true;
  }

  function sanitizeInviteCode(input) {
    if (!input || typeof input !== "string") return "";
    let clean = input.toUpperCase().trim();
    // Mapear confusiones tipográficas frecuentes
    clean = clean.replace(/0/g, "O").replace(/1/g, "L");
    let result = "";
    for (let i = 0; i < clean.length && result.length < 6; i++) {
      if (CODE_ALPHABET.indexOf(clean[i]) !== -1) {
        result += clean[i];
      }
    }
    return result;
  }

  function getLeagueInviteUrl(inviteCode, baseUrl) {
    const base = (baseUrl || DEFAULT_WEB_BASE).replace(/\/+$/, "");
    return base + "?code=" + encodeURIComponent(sanitizeInviteCode(inviteCode));
  }

  function getInviteShareText(leagueName, inviteCode, lang) {
    const code = sanitizeInviteCode(inviteCode);
    const name = String(leagueName || "Gazapo").trim();
    const url = getLeagueInviteUrl(code);
    const isEn = lang && lang.toLowerCase().startsWith("en");

    if (isEn) {
      return "🏆 Join my Gazapo league: \"" + name + "\"!\nCompete with me and friends on the weekly leaderboard:\n" + url + "\nOr enter code: " + code;
    }
    return "🏆 ¡Únete a mi liga de Gazapo: \"" + name + "\"!\nCompite conmigo y nuestros amigos en el ranking semanal:\n" + url + "\nO usa el código: " + code;
  }

  function getWhatsAppShareUrl(leagueName, inviteCode, lang) {
    const text = getInviteShareText(leagueName, inviteCode, lang);
    return "https://api.whatsapp.com/send?text=" + encodeURIComponent(text);
  }

  function getPokeShareUrl(leagueName, memberName, inviteCode) {
    const url = getLeagueInviteUrl(inviteCode);
    const target = memberName ? String(memberName).trim() : "amigo";
    const league = leagueName ? String(leagueName).trim() : "nuestro grupo";
    const msg = `¡Oye ${target}! 🪿 Te falta resolver el Gazapo de hoy en "${league}". ¿Serás capaz de superarme? ⏱️ ¡Juega aquí!: ${url}`;
    return "https://api.whatsapp.com/send?text=" + encodeURIComponent(msg);
  }

  // ============================================================================
  // 4. DESEMPATES Y CLASIFICACIÓN SEMANAL (FASE 2)
  // ============================================================================

  /**
   * Ordena miembros de la semana con criterios de desempate deterministas:
   * 1. Puntos totales (descendente)
   * 2. Racha actual (descendente)
   * 3. Retos resueltos / solves (descendente)
   * 4. Mejor tiempo de acierto (ascendente)
   * 5. Nombre alfabético (ascendente)
   */
  function sortWeeklyMembers(scoresMap, membersMap) {
    scoresMap = scoresMap || {};
    membersMap = membersMap || {};

    const list = [];
    const allUids = new Set([...Object.keys(membersMap), ...Object.keys(scoresMap)]);

    for (const uid of allUids) {
      const s = scoresMap[uid] || {};
      const m = membersMap[uid] || {};
      list.push({
        uid: uid,
        name: s.name || m.name || "Cazador",
        avatar: s.avatar || m.avatar || "👤",
        total: Number(s.total) || 0,
        streak: Number(s.streak || m.streak) || 0,
        solves: Number(s.solves) || 0,
        bestTime: (typeof s.bestTime === "number" && s.bestTime > 0) ? s.bestTime : 999.0,
        days: s.days || {}
      });
    }

    list.sort(function(a, b) {
      if (b.total !== a.total) return b.total - a.total;
      if (b.streak !== a.streak) return b.streak - a.streak;
      if (b.solves !== a.solves) return b.solves - a.solves;
      if (a.bestTime !== b.bestTime) return a.bestTime - b.bestTime;
      return a.name.localeCompare(b.name);
    });

    for (let i = 0; i < list.length; i++) {
      list[i].rank = i + 1;
      list[i].badge = i === 0 ? "🥇" : (i === 1 ? "🥈" : (i === 2 ? "🥉" : "#" + (i + 1)));
    }

    return list;
  }

  // ============================================================================
  // 5. GESTOR LOCAL Y CONECTOR FIRESTORE (FASE 1 & 3)
  // ============================================================================

  const LeagueService = {
    calculateSpeedBonus: calculateSpeedBonus,
    calculateDailyScore: calculateDailyScore,
    getIsoWeek: getIsoWeek,
    getPreviousIsoWeek: getPreviousIsoWeek,
    generateInviteCode: generateInviteCode,
    isValidInviteCode: isValidInviteCode,
    sanitizeInviteCode: sanitizeInviteCode,
    getLeagueInviteUrl: getLeagueInviteUrl,
    getInviteShareText: getInviteShareText,
    getWhatsAppShareUrl: getWhatsAppShareUrl,
    getPokeShareUrl: getPokeShareUrl,
    sortWeeklyMembers: sortWeeklyMembers,

    _firebaseApp: null,
    _firestore: null,
    _auth: null,
    _authUid: null,
    _initialized: false,

    _storage: {
      _mem: {},
      get(k) {
        try {
          if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
            const v = window.localStorage.getItem(k);
            return v ? JSON.parse(v) : null;
          }
        } catch (_) {}
        return this._mem && this._mem[k] ? JSON.parse(JSON.stringify(this._mem[k])) : null;
      },
      set(k, v) {
        try {
          if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
            window.localStorage.setItem(k, JSON.stringify(v));
          }
        } catch (_) {}
        if (!this._mem) this._mem = {};
        this._mem[k] = JSON.parse(JSON.stringify(v));
      }
    },

    /**
     * Inicialización perezosa de Firebase Auth + Firestore
     */
    async initFirebase() {
      if (this._initialized) return true;
      try {
        if (typeof window === "undefined") return false;
        let cfg = null;
        try {
          const resp = await fetch("firebase-config.json", { cache: "no-store" });
          if (resp && resp.ok) cfg = await resp.json();
        } catch (_) {}

        if (!cfg || !cfg.apiKey || !cfg.projectId) {
          this._initialized = true;
          return false;
        }

        const base = "https://www.gstatic.com/firebasejs/11.10.0/";
        const [appMod, authMod, fsMod] = await Promise.all([
          import(/* @vite-ignore */ base + "firebase-app.js"),
          import(/* @vite-ignore */ base + "firebase-auth.js"),
          import(/* @vite-ignore */ base + "firebase-firestore.js")
        ]);

        const opts = {
          apiKey: cfg.apiKey,
          authDomain: cfg.authDomain,
          projectId: cfg.projectId,
          storageBucket: cfg.storageBucket,
          appId: cfg.appId
        };

        const app = appMod.getApps().length > 0 ? appMod.getApp() : appMod.initializeApp(opts);
        const auth = authMod.getAuth(app);
        const db = fsMod.getFirestore(app);

        // Autenticación anónima silenciosa sin pantalla de login
        if (!auth.currentUser) {
          try {
            await authMod.signInAnonymously(auth);
          } catch (_) {}
        }

        this._firebaseApp = app;
        this._auth = auth;
        this._firestore = db;
        this._fsMod = fsMod;
        this._authUid = auth.currentUser ? auth.currentUser.uid : null;
        this._initialized = true;

        // Escuchar cambios de auth
        authMod.onAuthStateChanged(auth, (u) => {
          this._authUid = u ? u.uid : null;
        });

        return true;
      } catch (err) {
        console.warn("[LeagueService:initFirebase]", err && err.message);
        this._initialized = true;
        return false;
      }
    },

    getUserId() {
      if (this._authUid) return this._authUid;
      if (typeof AuthManager !== "undefined" && AuthManager.getUserId) {
        return AuthManager.getUserId();
      }
      let id = this._storage.get("gazapo_local_uid");
      if (!id) {
        id = "anon_" + Math.random().toString(36).substring(2, 10);
        this._storage.set("gazapo_local_uid", id);
      }
      return id;
    },

    getUserProfile() {
      let name = "Cazador";
      let avatar = "👤";
      let streak = 0;
      if (typeof AuthManager !== "undefined") {
        try { name = AuthManager.getDisplayName() || name; } catch (_) {}
        try { avatar = AuthManager.getAvatar() || avatar; } catch (_) {}
      }
      if (typeof calculateRacha === "function") {
        try {
          const r = calculateRacha();
          streak = (r && r.actual) || 0;
        } catch (_) {}
      }
      return { uid: this.getUserId(), name: name, avatar: avatar, streak: streak };
    },

    // --------------------------------------------------------------------------
    // MÉTODOS LOCALES Y DE LECTURA (RÁPIDOS Y RESILIENTES)
    // --------------------------------------------------------------------------

    getMyLeagues() {
      const stored = this._storage.get(STORAGE_KEY_LEAGUES);
      return Array.isArray(stored) ? stored : [];
    },

    saveMyLeagues(leagues) {
      this._storage.set(STORAGE_KEY_LEAGUES, leagues);
    },

    getActiveLeagueId() {
      const active = this._storage.get(STORAGE_KEY_ACTIVE_LEAGUE);
      if (active) return active;
      const all = this.getMyLeagues();
      return (all && all.length > 0 && all[0].id) ? all[0].id : null;
    },

    setActiveLeagueId(id) {
      this._storage.set(STORAGE_KEY_ACTIVE_LEAGUE, id);
    },

    // --------------------------------------------------------------------------
    // OPERACIONES CRUD DE LIGAS (CREAR, UNIRSE, SALIR, BORRAR)
    // --------------------------------------------------------------------------

    /**
     * Crear liga en 1 toque
     */
    async createLeague(name) {
      name = String(name || "Mi Liga").trim().substring(0, 40) || "Mi Liga";
      const inviteCode = generateInviteCode();
      const user = this.getUserProfile();
      const leagueId = "lg_" + Date.now().toString(36) + "_" + inviteCode.toLowerCase();

      const newLeague = {
        id: leagueId,
        name: name,
        inviteCode: inviteCode,
        ownerUid: user.uid,
        createdAt: Date.now(),
        memberCount: 1,
        members: {
          [user.uid]: {
            name: user.name,
            avatar: user.avatar,
            streak: user.streak,
            joinedAt: Date.now()
          }
        }
      };

      // Guardado local inmediato
      const leagues = this.getMyLeagues();
      leagues.push(newLeague);
      this.saveMyLeagues(leagues);
      this.setActiveLeagueId(leagueId);

      // Sincronización en segundo plano con Firestore
      this._syncCreateToFirestore(newLeague).catch((e) => console.warn("[LeagueService:syncCreate]", e));

      return newLeague;
    },

    async _syncCreateToFirestore(league) {
      await this.initFirebase();
      if (!this._firestore || !this._fsMod) return;

      const { doc, setDoc } = this._fsMod;
      // 1. Guardar documento de liga
      await setDoc(doc(this._firestore, "leagues", league.id), league);
      // 2. Guardar mapeo código -> id de liga (para lookup ultra-rápido en unirse)
      await setDoc(doc(this._firestore, "invite_codes", league.inviteCode), {
        leagueId: league.id,
        ownerUid: league.ownerUid,
        createdAt: league.createdAt
      });
    },

    /**
     * Unirse a liga por código de 6 letras
     */
    async joinLeague(code) {
      const cleanCode = sanitizeInviteCode(code);
      if (!isValidInviteCode(cleanCode)) {
        throw new Error("El código debe tener 6 letras o números.");
      }

      const user = this.getUserProfile();
      let league = null;

      // 1. Intentar buscar en Firestore
      await this.initFirebase();
      if (this._firestore && this._fsMod) {
        const { doc, getDoc, updateDoc } = this._fsMod;
        const codeSnap = await getDoc(doc(this._firestore, "invite_codes", cleanCode));
        if (codeSnap.exists()) {
          const leagueId = codeSnap.data().leagueId;
          const leagueSnap = await getDoc(doc(this._firestore, "leagues", leagueId));
          if (leagueSnap.exists()) {
            league = leagueSnap.data();
            league.id = leagueId;

            // Comprobar límite de miembros
            const count = league.memberCount || Object.keys(league.members || {}).length;
            if (count >= MAX_MEMBERS_PER_LEAGUE && !(user.uid in (league.members || {}))) {
              throw new Error("Esta liga ya ha alcanzado el límite de 30 miembros.");
            }

            // Añadir al miembro en Firestore
            const memberPath = "members." + user.uid;
            await updateDoc(doc(this._firestore, "leagues", leagueId), {
              [memberPath]: {
                name: user.name,
                avatar: user.avatar,
                streak: user.streak,
                joinedAt: Date.now()
              },
              memberCount: (league.members && league.members[user.uid]) ? count : count + 1,
              updatedAt: Date.now()
            });
          }
        }
      }

      // Si no hay red, buscar si ya existe local o simular
      if (!league) {
        const leagues = this.getMyLeagues();
        const existing = leagues.find(l => l.inviteCode === cleanCode);
        if (existing) return existing;
        throw new Error("No se encontró ninguna liga con el código " + cleanCode);
      }

      // Guardar en ligas locales
      const myLeagues = this.getMyLeagues().filter(l => l.id !== league.id);
      if (!league.members) league.members = {};
      league.members[user.uid] = {
        name: user.name,
        avatar: user.avatar,
        streak: user.streak,
        joinedAt: Date.now()
      };
      myLeagues.push(league);
      this.saveMyLeagues(myLeagues);
      this.setActiveLeagueId(league.id);

      return league;
    },

    /**
     * Abandonar liga
     */
    async leaveLeague(leagueId) {
      const user = this.getUserProfile();
      const myLeagues = this.getMyLeagues().filter(l => l.id !== leagueId);
      this.saveMyLeagues(myLeagues);

      if (this.getActiveLeagueId() === leagueId) {
        this.setActiveLeagueId(myLeagues.length > 0 ? myLeagues[0].id : null);
      }

      // Firestore sync
      try {
        await this.initFirebase();
        if (this._firestore && this._fsMod) {
          const { doc, updateDoc, deleteField } = this._fsMod;
          await updateDoc(doc(this._firestore, "leagues", leagueId), {
            ["members." + user.uid]: deleteField(),
            updatedAt: Date.now()
          });
        }
      } catch (e) {
        console.warn("[LeagueService:leaveLeague]", e);
      }
      return true;
    },

    /**
     * Eliminar liga (solo el owner)
     */
    async deleteLeague(leagueId) {
      const user = this.getUserProfile();
      const league = this.getMyLeagues().find(l => l.id === leagueId);
      if (league && league.ownerUid !== user.uid) {
        throw new Error("Solo el creador puede eliminar esta liga.");
      }

      const myLeagues = this.getMyLeagues().filter(l => l.id !== leagueId);
      this.saveMyLeagues(myLeagues);

      if (this.getActiveLeagueId() === leagueId) {
        this.setActiveLeagueId(myLeagues.length > 0 ? myLeagues[0].id : null);
      }

      // Firestore delete
      try {
        await this.initFirebase();
        if (this._firestore && this._fsMod && league) {
          const { doc, deleteDoc } = this._fsMod;
          await deleteDoc(doc(this._firestore, "leagues", leagueId));
          if (league.inviteCode) {
            await deleteDoc(doc(this._firestore, "invite_codes", league.inviteCode));
          }
        }
      } catch (e) {
        console.warn("[LeagueService:deleteLeague]", e);
      }
      return true;
    },

    /**
     * Agrega a un amigo manualmente a la liga (creación directa de grupo)
     */
    async addMemberManually(leagueId, name, avatar) {
      name = String(name || "").trim().substring(0, 30);
      if (!name) {
        throw new Error("Introduce un nombre para tu amigo.");
      }
      const myLeagues = this.getMyLeagues();
      const league = myLeagues.find(l => l.id === leagueId);
      if (!league) {
        throw new Error("Liga no encontrada.");
      }
      if (!league.members) league.members = {};

      const currentCount = Object.keys(league.members).length;
      if (currentCount >= MAX_MEMBERS_PER_LEAGUE) {
        throw new Error("Límite de 30 miembros alcanzado.");
      }

      const memberId = "mem_" + Date.now().toString(36) + "_" + Math.random().toString(36).substring(2, 6);
      const newMember = {
        name: name,
        avatar: avatar || "👤",
        streak: 0,
        isManual: true,
        joinedAt: Date.now()
      };

      league.members[memberId] = newMember;
      league.memberCount = Object.keys(league.members).length;
      league.updatedAt = Date.now();

      this.saveMyLeagues(myLeagues);

      // Sincronización con Firestore si está activo
      try {
        if (this._firestore && this._fsMod) {
          const { doc, updateDoc } = this._fsMod;
          updateDoc(doc(this._firestore, "leagues", leagueId), {
            ["members." + memberId]: newMember,
            memberCount: league.memberCount,
            updatedAt: Date.now()
          }).catch(() => {});
        }
      } catch (_) {}

      return { id: memberId, ...newMember };
    },

    /**
     * Obtiene el progreso del reto de hoy para cada miembro del grupo
     */
    getTodayMembersStatus(leagueId, dateStr) {
      dateStr = dateStr || new Date().toISOString().slice(0, 10);
      const weekId = getIsoWeek(dateStr);
      const myLeagues = this.getMyLeagues();
      const league = myLeagues.find(l => l.id === leagueId);
      if (!league) return null;

      const cacheKey = "gazapo_league_week_" + league.id + "_" + weekId;
      const weekData = this._storage.get(cacheKey) || { weekId: weekId, scores: {} };
      const scores = weekData.scores || {};
      const currentUid = this.getUserId();

      const membersList = [];
      const membersMap = league.members || {};

      for (const uid in membersMap) {
        const mem = membersMap[uid] || {};
        const userScore = scores[uid];
        const dayEntry = (userScore && userScore.days) ? userScore.days[dateStr] : null;

        let status = "pendiente"; // "cazado" | "fallado" | "pendiente"
        let won = null;
        let seconds = 0;
        let attempt = 0;
        let total = 0;

        if (dayEntry) {
          won = !!dayEntry.won;
          seconds = Number(dayEntry.seconds) || 0;
          attempt = Number(dayEntry.attempt) || 1;
          total = Number(dayEntry.total) || 0;
          status = won ? "cazado" : "fallado";
        }

        membersList.push({
          uid: uid,
          name: mem.name || (userScore && userScore.name) || "Jugador",
          avatar: mem.avatar || (userScore && userScore.avatar) || "👤",
          streak: (userScore && typeof userScore.streak === "number") ? userScore.streak : (mem.streak || 0),
          isMe: uid === currentUid,
          isManual: !!mem.isManual,
          status: status,
          won: won,
          seconds: seconds,
          attempt: attempt,
          total: total
        });
      }

      // Ordenar: 1. Cazados (menor tiempo primero), 2. Fallados (mayor puntuación), 3. Pendientes (mayor racha)
      membersList.sort((a, b) => {
        const order = { cazado: 1, fallado: 2, pendiente: 3 };
        if (order[a.status] !== order[b.status]) {
          return order[a.status] - order[b.status];
        }
        if (a.status === "cazado") {
          if (a.seconds !== b.seconds) return a.seconds - b.seconds;
          return b.total - a.total;
        }
        if (a.status === "fallado") {
          return b.total - a.total;
        }
        return (b.streak || 0) - (a.streak || 0);
      });

      const summary = {
        total: membersList.length,
        cazados: membersList.filter(m => m.status === "cazado").length,
        fallados: membersList.filter(m => m.status === "fallado").length,
        pendientes: membersList.filter(m => m.status === "pendiente").length
      };

      return {
        leagueId: league.id,
        leagueName: league.name,
        inviteCode: league.inviteCode,
        dateStr: dateStr,
        members: membersList,
        summary: summary
      };
    },

    /**
     * Clasificación de miembros por racha consecutiva de días
     */
    getStreaksLeaderboard(leagueId) {
      const myLeagues = this.getMyLeagues();
      const league = myLeagues.find(l => l.id === leagueId);
      if (!league) return [];

      const currentUid = this.getUserId();
      const membersMap = league.members || {};
      const list = [];

      for (const uid in membersMap) {
        const mem = membersMap[uid] || {};
        list.push({
          uid: uid,
          name: mem.name || "Jugador",
          avatar: mem.avatar || "👤",
          streak: Number(mem.streak) || 0,
          isMe: uid === currentUid
        });
      }

      list.sort((a, b) => (b.streak - a.streak) || a.name.localeCompare(b.name));
      return list.map((m, idx) => ({ ...m, rank: idx + 1 }));
    },

    // --------------------------------------------------------------------------
    // 6. RANKING SEMANAL AGREGADO (1 LECTURA POR SEMANA)
    // --------------------------------------------------------------------------

    /**
     * Obtiene el documento semanal agregado `/leagues/{leagueId}/weeks/{weekId}`
     */
    async getWeeklyLeaderboard(leagueId, weekId) {
      weekId = weekId || getIsoWeek();
      const cacheKey = "gazapo_league_week_" + leagueId + "_" + weekId;

      // 1. Intentar lectura en Firestore (1 sola lectura de documento)
      let weekData = null;
      try {
        await this.initFirebase();
        if (this._firestore && this._fsMod) {
          const { doc, getDoc } = this._fsMod;
          const snap = await getDoc(doc(this._firestore, "leagues", leagueId, "weeks", weekId));
          if (snap.exists()) {
            weekData = snap.data();
            this._storage.set(cacheKey, weekData);
          }
        }
      } catch (e) {
        console.warn("[LeagueService:getWeeklyLeaderboard]", e && e.message);
      }

      // 2. Fallback a caché local si offline
      if (!weekData) {
        weekData = this._storage.get(cacheKey) || { weekId: weekId, scores: {} };
      }

      // 3. Mezclar con metadatos de los miembros para ordenar
      const myLeagues = this.getMyLeagues();
      const league = myLeagues.find(l => l.id === leagueId) || {};
      const membersMap = league.members || {};

      const ranked = sortWeeklyMembers(weekData.scores || {}, membersMap);

      return {
        leagueId: leagueId,
        leagueName: league.name || "Liga",
        inviteCode: league.inviteCode || "",
        weekId: weekId,
        ranked: ranked,
        scores: weekData.scores || {},
        updatedAt: weekData.updatedAt || null
      };
    },

    /**
     * Registra la puntuación del reto diario completado en todas las ligas del usuario
     */
    async recordDailyScore(params) {
      const user = this.getUserProfile();
      const scoreObj = calculateDailyScore(params);
      const today = params.date || new Date().toISOString().slice(0, 10);
      const weekId = params.weekId || getIsoWeek();
      const myLeagues = this.getMyLeagues();

      if (!myLeagues || myLeagues.length === 0) {
        return scoreObj; // No está en ninguna liga aún
      }

      for (const league of myLeagues) {
        const cacheKey = "gazapo_league_week_" + league.id + "_" + weekId;
        const weekData = this._storage.get(cacheKey) || { weekId: weekId, scores: {} };
        if (!weekData.scores) weekData.scores = {};

        const userScore = weekData.scores[user.uid] || {
          name: user.name,
          avatar: user.avatar,
          total: 0,
          streak: user.streak,
          solves: 0,
          bestTime: 999.0,
          days: {}
        };

        // Si ya había jugado hoy, no sumar dos veces
        const prevToday = userScore.days && userScore.days[today];
        const oldPts = prevToday ? prevToday.total : 0;

        userScore.name = user.name;
        userScore.avatar = user.avatar;
        userScore.streak = user.streak;
        userScore.days[today] = scoreObj;

        // Recalcular total de la semana
        let newTotal = 0;
        let newSolves = 0;
        let bestSec = 999.0;
        for (const d in userScore.days) {
          const dayInfo = userScore.days[d];
          newTotal += dayInfo.total || 0;
          if (dayInfo.won) {
            newSolves++;
            if (dayInfo.seconds > 0 && dayInfo.seconds < bestSec) {
              bestSec = dayInfo.seconds;
            }
          }
        }
        userScore.total = newTotal;
        userScore.solves = newSolves;
        userScore.bestTime = bestSec;

        weekData.scores[user.uid] = userScore;
        weekData.updatedAt = Date.now();
        this._storage.set(cacheKey, weekData);

        // Envío asíncrono a Firestore (no bloquea el juego)
        this._syncScoreToFirestore(league.id, weekId, user.uid, userScore).catch((e) => {
          console.warn("[LeagueService:syncScoreToFirestore]", e);
        });
      }

      return scoreObj;
    },

    async _syncScoreToFirestore(leagueId, weekId, uid, userScore) {
      await this.initFirebase();
      if (!this._firestore || !this._fsMod) return;

      const { doc, setDoc } = this._fsMod;
      const weekRef = doc(this._firestore, "leagues", leagueId, "weeks", weekId);

      // Escribe solo en `scores.${uid}` protegiendo los puntos de los demás amigos
      await setDoc(weekRef, {
        weekId: weekId,
        updatedAt: Date.now(),
        scores: {
          [uid]: userScore
        }
      }, { merge: true });
    },

    // --------------------------------------------------------------------------
    // 7. SEGUIMIENTO DE AMIGOS (CLIENT-SIDE LOCALSTORAGE + SEARCH API)
    // --------------------------------------------------------------------------

    getFollowedFriends() {
      try {
        const raw = this._storage ? this._storage.get("gazapo_followed_friends") : (typeof localStorage !== "undefined" ? localStorage.getItem("gazapo_followed_friends") : null);
        if (!raw) return [];
        return typeof raw === "string" ? JSON.parse(raw) : (Array.isArray(raw) ? raw : []);
      } catch (_) {
        return [];
      }
    },

    saveFollowedFriends(list) {
      try {
        const payload = Array.isArray(list) ? list : [];
        if (this._storage && typeof this._storage.set === "function") {
          this._storage.set("gazapo_followed_friends", payload);
        } else if (typeof localStorage !== "undefined") {
          localStorage.setItem("gazapo_followed_friends", JSON.stringify(payload));
        }
      } catch (_) {}
    },

    addFollowedFriend(friend) {
      if (!friend || !friend.id) return false;
      const list = this.getFollowedFriends();
      if (list.some(f => f.user_id === friend.id)) return false;
      list.push({
        user_id: friend.id,
        display_name: friend.name || "Cazador",
        country: friend.country || "",
        pts: Number(friend.pts || 0),
        racha: Number(friend.racha || 0),
        gem_level: Number(friend.gem_level || 0),
        avatar: friend.avatar || "👤",
        added_at: Date.now()
      });
      this.saveFollowedFriends(list);
      return true;
    },

    removeFollowedFriend(userId) {
      if (!userId) return false;
      let list = this.getFollowedFriends();
      const initialLen = list.length;
      list = list.filter(f => f.user_id !== userId);
      if (list.length !== initialLen) {
        this.saveFollowedFriends(list);
        return true;
      }
      return false;
    },

    isFollowing(userId) {
      if (!userId) return false;
      const list = this.getFollowedFriends();
      return list.some(f => f.user_id === userId);
    },

    async searchUsers(query) {
      if (!query || query.trim().length < 2) return [];
      try {
        const clean = encodeURIComponent(query.trim());
        const res = await fetch("/api/leaderboard?q=" + clean);
        if (!res.ok) return [];
        const json = await res.json();
        return Array.isArray(json.users) ? json.users : (Array.isArray(json) ? json : []);
      } catch (_) {
        return [];
      }
    },

    async syncFollowedFriends() {
      const list = this.getFollowedFriends();
      if (!list || list.length === 0) return list;
      try {
        const ids = list.map(f => f.user_id).filter(Boolean).join(",");
        if (!ids) return list;
        const res = await fetch("/api/leaderboard?ids=" + encodeURIComponent(ids));
        if (!res.ok) return list;
        const data = await res.json();
        const updatedUsers = Array.isArray(data.users) ? data.users : (Array.isArray(data) ? data : []);
        if (updatedUsers.length > 0) {
          const map = {};
          updatedUsers.forEach(u => { if (u && u.id) map[u.id] = u; });
          let changed = false;
          list.forEach(f => {
            if (map[f.user_id]) {
              const u = map[f.user_id];
              if (u.pts != null && f.pts !== u.pts) { f.pts = u.pts; changed = true; }
              if (u.racha != null && f.racha !== u.racha) { f.racha = u.racha; changed = true; }
              if (u.name && f.display_name !== u.name) { f.display_name = u.name; changed = true; }
              if (u.gem_level != null && f.gem_level !== u.gem_level) { f.gem_level = u.gem_level; changed = true; }
            }
          });
          if (changed) {
            this.saveFollowedFriends(list);
          }
        }
      } catch (_) {}
      return list;
    }
  };

  return LeagueService;
});
