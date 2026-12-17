/**
 * app/js/error-manager.js — Sistema Centralizado de Captura y Manejo de Errores
 * para Gazapo (iOS, Android y Web).
 *
 * Características:
 * - Error Boundaries modulares (guard, safeSync, safeJson, safeGet).
 * - Global Exception Handlers (window.onerror y unhandledrejection).
 * - Context Enrichment (pantalla activa, ID de vídeo, estado de red, plataforma, memoria).
 * - Registro en desarrollo con styled console y buffer circular local (0 PII).
 * - Recuperación automática de UI: desbloqueo de spinners, retorno seguro a Home.
 * - Mensajes claros, no técnicos y accionables para el usuario final en producción.
 */

(function(global) {
  'use strict';

  // Almacenamiento circular de últimos errores en memoria
  const MAX_MEMORY_LOGS = 25;
  const MAX_STORED_CRASHES = 5;
  const CRASH_STORAGE_KEY = 'gazapo_crash_log';
  const memoryLogs = [];

  // Detección de entorno
  function isDevEnvironment() {
    try {
      if (typeof location !== 'undefined') {
        const host = location.hostname;
        if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host.endsWith('.local')) {
          return true;
        }
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  // Extracción de contexto actual del sistema
  function captureSystemContext(extraContext) {
    const ctx = {
      timestamp: new Date().toISOString(),
      online: typeof navigator !== 'undefined' ? !!navigator.onLine : true,
      screen: 'unknown',
      videoId: null,
      platform: 'web',
      url: typeof location !== 'undefined' ? location.pathname + location.search : '',
      viewport: typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown'
    };

    try {
      if (typeof window !== 'undefined' && window.Capacitor && window.Capacitor.getPlatform) {
        ctx.platform = window.Capacitor.getPlatform();
      }
    } catch (_) {}

    try {
      if (typeof document !== 'undefined') {
        const activeScr = document.querySelector('.screen.active');
        if (activeScr && activeScr.id) {
          ctx.screen = activeScr.id.replace('screen-', '');
        }
      }
    } catch (_) {}

    try {
      if (typeof global !== 'undefined' && global.V && global.V.id) {
        ctx.videoId = global.V.id;
      }
    } catch (_) {}

    if (extraContext && typeof extraContext === 'object') {
      Object.assign(ctx, extraContext);
    }

    return ctx;
  }

  // Normalización de excepciones a objeto estructurado
  function normalizeError(err, fallbackTag) {
    if (!err) {
      return {
        name: 'UnknownError',
        message: 'Error no especificado',
        stack: '',
        type: 'unknown',
        tag: fallbackTag || 'General'
      };
    }

    if (typeof err === 'string') {
      return {
        name: 'Error',
        message: err,
        stack: '',
        type: 'string',
        tag: fallbackTag || 'General'
      };
    }

    const message = err.message || String(err);
    const name = err.name || 'Error';
    const stack = err.stack || '';

    // Clasificación de tipo de error
    let type = 'runtime';
    const msgLower = message.toLowerCase();
    if (msgLower.includes('network') || msgLower.includes('fetch') || msgLower.includes('timeout') || msgLower.includes('abort') || name === 'AbortError') {
      type = 'network';
    } else if (msgLower.includes('syntax') || name === 'SyntaxError') {
      type = 'syntax';
    } else if (msgLower.includes('null') || msgLower.includes('undefined') || name === 'TypeError') {
      type = 'null_pointer';
    } else if (msgLower.includes('media') || msgLower.includes('video') || msgLower.includes('decode')) {
      type = 'media';
    } else if (msgLower.includes('quota') || name === 'QuotaExceededError') {
      type = 'storage';
    }

    return {
      name: name,
      message: message,
      stack: stack,
      type: type,
      tag: err.tag || fallbackTag || 'General'
    };
  }

  // Liberación automática de bloqueos de interfaz ante fallos
  function releaseUiLocks() {
    try {
      if (typeof global._releaseUiLockOnCrash === 'function') {
        global._releaseUiLockOnCrash();
      }
      if (typeof document !== 'undefined') {
        document.body.classList.remove('video-loading-lock');
        const spinner = document.getElementById('spinner');
        if (spinner) spinner.classList.remove('show');
        const hl = document.getElementById('historyList');
        if (hl) hl.style.pointerEvents = '';
        document.querySelectorAll('.loading-play').forEach(function(el) {
          el.classList.remove('loading-play');
        });
      }
    } catch (_) {}
  }

  function hasLocalStorage() {
    try {
      return typeof window !== 'undefined' && 'localStorage' in window && window.localStorage !== null;
    } catch (_) {
      return false;
    }
  }

  // Persistencia segura en localStorage (máx 5 entradas)
  function persistCrash(entry) {
    try {
      if (!hasLocalStorage()) return;
      let logs = [];
      try {
        const raw = window.localStorage.getItem(CRASH_STORAGE_KEY);
        if (raw) logs = JSON.parse(raw);
        if (!Array.isArray(logs)) logs = [];
      } catch (_) {
        logs = [];
      }
      logs.push(entry);
      if (logs.length > MAX_STORED_CRASHES) {
        logs = logs.slice(-MAX_STORED_CRASHES);
      }
      window.localStorage.setItem(CRASH_STORAGE_KEY, JSON.stringify(logs));
    } catch (_) {}
  }

  // Sistema Central de Manejo de Errores
  const ErrorManager = {
    _consecutiveErrors: 0,
    _lastErrorTime: 0,

    /**
     * Registra y gestiona un error de forma centralizada.
     * @param {Error|string|any} error - El error ocurrido.
     * @param {Object} [options] - Opciones de reporte y recuperación.
     * @param {string} [options.tag] - Etiqueta del módulo (e.g. 'VideoEngine', 'Leaderboard').
     * @param {Object} [options.context] - Metadatos adicionales para depuración.
     * @param {boolean} [options.silent] - Si es true, no muestra notificación visual al usuario.
     * @param {string} [options.userMessage] - Mensaje personalizado para el usuario.
     * @param {Function} [options.recovery] - Acción de recuperación (e.g. volver a Home).
     */
    report(error, options) {
      options = options || {};
      const tag = options.tag || 'General';
      const normalized = normalizeError(error, tag);
      const ctx = captureSystemContext(options.context);

      const entry = {
        name: normalized.name,
        message: normalized.message,
        type: normalized.type,
        tag: normalized.tag,
        stack: normalized.stack,
        context: ctx
      };

      // Guardar en buffer en memoria
      memoryLogs.push(entry);
      if (memoryLogs.length > MAX_MEMORY_LOGS) {
        memoryLogs.shift();
      }

      // Prevenir cascadas o bucles infinitos de errores
      const now = Date.now();
      if (now - this._lastErrorTime < 4000) {
        this._consecutiveErrors++;
      } else {
        this._consecutiveErrors = 1;
      }
      this._lastErrorTime = now;

      // Siempre liberar bloqueos de interfaz si hubo un fallo
      releaseUiLocks();

      // Registro visible en desarrollo / consola
      if (isDevEnvironment()) {
        const badgeStyle = 'background: #ef4444; color: white; font-weight: bold; padding: 2px 6px; border-radius: 4px;';
        const tagStyle = 'background: #1e293b; color: #38bdf8; font-weight: bold; padding: 2px 6px; border-radius: 4px;';
        try {
          console.groupCollapsed(`%c[ERROR]%c [${tag}] ${normalized.message}`, badgeStyle, tagStyle);
          console.log('Timestamp:', ctx.timestamp);
          console.log('Type:', normalized.type);
          console.log('Context:', ctx);
          if (normalized.stack) console.log('Stack:\n' + normalized.stack);
          console.groupEnd();
        } catch (_) {
          console.error(`[GazapoError:${tag}]`, normalized.message, ctx);
        }
      } else {
        // En producción registrar de forma concisa
        console.warn(`[Gazapo:${tag}]`, normalized.message);
      }

      // Persistir si es un error no capturado o crítico
      if (options.isFatal || normalized.type === 'null_pointer' || normalized.type === 'syntax') {
        persistCrash(entry);
      }

      // Notificación visual accionable al usuario
      if (!options.silent) {
        this.notifyUser(normalized, options);
      }

      // Ejecutar acción de recuperación personalizada si se proporcionó
      if (typeof options.recovery === 'function') {
        try {
          options.recovery();
        } catch (recErr) {
          console.warn('[ErrorManager] Fallo en acción de recuperación:', recErr);
        }
      } else if (this._consecutiveErrors >= 3) {
        // Modo a prueba de fallos: si ocurren 3 o más errores seguidos, restablecer a pantalla principal
        this._safeResetToHome();
      }

      return entry;
    },

    /**
     * Muestra una notificación comprensible y no técnica al usuario.
     */
    notifyUser(normalized, options) {
      if (typeof window === 'undefined') return;

      let msg = options.userMessage;
      if (!msg) {
        // Mensajes localizados según el tipo de fallo
        const isEs = (typeof global.LANG === 'undefined' || global.LANG === 'es');
        switch (normalized.type) {
          case 'network':
            msg = isEs
              ? 'Problema de conexión. Comprueba tu red e inténtalo de nuevo.'
              : 'Connection issue. Please check your network and try again.';
            break;
          case 'media':
            msg = isEs
              ? 'No se pudo reproducir este vídeo. Prueba con otro reto.'
              : 'Could not play this video. Try another challenge.';
            break;
          case 'null_pointer':
          case 'syntax':
            msg = isEs
              ? 'Error al procesar los datos. Se ha restablecido el estado.'
              : 'Error processing challenge data. State restored.';
            break;
          case 'storage':
            msg = isEs
              ? 'Espacio de almacenamiento casi lleno en tu dispositivo.'
              : 'Device storage is almost full.';
            break;
          default:
            msg = isEs
              ? 'Ha ocurrido un error inesperado. Inténtalo de nuevo.'
              : 'An unexpected error occurred. Please try again.';
            break;
        }
      }

      // Mostrar toast si está disponible
      try {
        if (typeof global.toast === 'function') {
          global.toast(msg);
        } else {
          const toastEl = document.getElementById('toast');
          if (toastEl) {
            if (toastEl.firstElementChild) toastEl.firstElementChild.textContent = msg;
            toastEl.classList.add('show');
            setTimeout(() => toastEl.classList.remove('show'), 3500);
          }
        }
      } catch (_) {}
    },

    /**
     * Restablece la UI a Home de forma segura ante bucles de fallos.
     */
    _safeResetToHome() {
      try {
        this._consecutiveErrors = 0;
        // No abortar una partida que está funcionando: un error transitorio
        // de un listener (p. ej. un evento error residual al liberar el
        // decodificador) no debe devolver al jugador a la home a mitad de vídeo.
        try {
          const player = document.getElementById('screen-player');
          const vEl = document.getElementById('realVideo');
          if (player && player.classList.contains('active') && vEl &&
              !vEl.paused && (vEl.currentTime || 0) > 0) {
            return;
          }
        } catch (_) {}
        if (typeof global.show === 'function') {
          global.show('home');
        } else if (typeof document !== 'undefined') {
          document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
          const home = document.getElementById('screen-home');
          if (home) home.classList.add('active');
        }
        if (typeof global.stopAll === 'function') {
          global.stopAll();
        }
      } catch (_) {}
    },

    /**
     * Devuelve el historial en memoria de errores recientes.
     */
    getRecentErrors() {
      return memoryLogs.slice();
    },

    /**
     * Limpia el registro de errores en memoria y disco.
     */
    clearLogs() {
      memoryLogs.length = 0;
      try {
        if (hasLocalStorage()) {
          window.localStorage.removeItem(CRASH_STORAGE_KEY);
        }
      } catch (_) {}
    }
  };

  // Error Boundary y helpers de ejecución segura
  const ErrorBoundary = {
    /**
     * Protege una función asíncrona o promesa contra excepciones.
     * @param {string} tag - Identificador del módulo.
     * @param {Function} asyncFn - Función asíncrona a ejecutar.
     * @param {Object} [options] - Opciones de error, fallback y recuperación.
     */
    async guard(tag, asyncFn, options) {
      options = options || {};
      options.tag = tag;
      try {
        return await asyncFn();
      } catch (err) {
        ErrorManager.report(err, options);
        if (typeof options.fallback === 'function') {
          try {
            return options.fallback(err);
          } catch (_) {
            return null;
          }
        }
        return options.fallback !== undefined ? options.fallback : null;
      }
    },

    /**
     * Protege una función síncrona contra excepciones.
     * @param {string} tag - Identificador del módulo.
     * @param {Function} syncFn - Función síncrona a ejecutar.
     * @param {*} [fallback] - Valor de respaldo en caso de fallo.
     * @param {Object} [options] - Opciones de reporte.
     */
    safeSync(tag, syncFn, fallback, options) {
      options = options || {};
      options.tag = tag;
      try {
        return syncFn();
      } catch (err) {
        ErrorManager.report(err, options);
        return fallback !== undefined ? fallback : null;
      }
    },

    /**
     * Parseo seguro de JSON que nunca lanza excepción.
     * @param {string} jsonString - Cadena a parsear.
     * @param {*} [fallback=null] - Valor en caso de fallo.
     */
    safeJson(jsonString, fallback = null) {
      if (!jsonString || typeof jsonString !== 'string') return fallback;
      try {
        return JSON.parse(jsonString);
      } catch (_) {
        return fallback;
      }
    },

    /**
     * Acceso seguro a propiedades anidadas evitando TypeErrors de null/undefined.
     * @param {Object} target - Objeto raíz.
     * @param {string} path - Ruta separada por puntos (e.g. 'user.profile.name').
     * @param {*} [fallback=null] - Valor de respaldo si no existe o es null.
     */
    safeGet(target, path, fallback = null) {
      if (!target || typeof target !== 'object' || !path) return fallback;
      const parts = String(path).split('.');
      let curr = target;
      for (let i = 0; i < parts.length; i++) {
        if (curr === null || curr === undefined) return fallback;
        curr = curr[parts[i]];
      }
      return curr !== undefined && curr !== null ? curr : fallback;
    }
  };

  // Handlers Globales de Excepción
  if (typeof window !== 'undefined') {
    // Captura de errores síncronos no controlados
    window.addEventListener('error', function(event) {
      // Ignorar errores de extensiones del navegador
      if (event.filename && event.filename.includes('extension://')) return;

      ErrorManager.report(event.error || event.message, {
        tag: 'GlobalWindow',
        isFatal: true,
        context: {
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno
        }
      });
    });

    // Captura de promesas rechazadas no controladas
    window.addEventListener('unhandledrejection', function(event) {
      ErrorManager.report(event.reason, {
        tag: 'UnhandledRejection',
        isFatal: true
      });
    });

    // Drenar errores tempranos si se capturaron antes de cargar este script
    if (Array.isArray(window.__earlyErrors) && window.__earlyErrors.length > 0) {
      const early = window.__earlyErrors.splice(0);
      early.forEach(function(item) {
        ErrorManager.report(item.error || item.message, {
          tag: 'EarlyInit',
          context: item.context
        });
      });
    }
  }

  // Exportar al ámbito global y a CommonJS si aplica
  global.ErrorManager = ErrorManager;
  global.ErrorBoundary = ErrorBoundary;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ErrorManager, ErrorBoundary };
  }

})(typeof window !== 'undefined' ? window : globalThis);
