/**
 * GAZAPO — MONETIZATION MANAGER (EntitlementManager, BillingProvider & AppOpenAdManager)
 *
 * Módulo centralizado de monetización híbrida de alto LTV:
 * - EntitlementManager: Unifica derechos (Pase Vitalicio 10 € Grandfathered + Suscripciones).
 * - BillingProvider: Capa de compras con soporte para StoreKit / Play Billing y adaptador RevenueCat.
 * - AppOpenAdManager: Anuncios de apertura con guardarraíles estrictos (Día 2+, 2 sesiones, 6h cooldown, no deep links).
 * - MonetizationRemoteConfig: Configuración remota para planes, precios y control de paywalls.
 *
 * NOTA DE COMPATIBILIDAD CRÍTICA:
 * CERO uso de encadenamiento opcional ni fusion de nulos para compatibilidad Safari 12 / Chrome 79.
 */

(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    var mod = factory();
    root.EntitlementManager = mod.EntitlementManager;
    root.BillingProvider = mod.BillingProvider;
    root.NativeStoreBillingProvider = mod.NativeStoreBillingProvider;
    root.RevenueCatBillingProvider = mod.RevenueCatBillingProvider;
    root.AppOpenAdManager = mod.AppOpenAdManager;
    root.MonetizationRemoteConfig = mod.MonetizationRemoteConfig;
  }
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function() {
  "use strict";

  // Almacenamiento seguro agnóstico (localStorage o memoria para tests unitarios)
  var _memoryStorage = {};
  var StorageBridge = {
    getItem: function(key) {
      try {
        if (typeof localStorage !== "undefined" && localStorage && localStorage.getItem) {
          return localStorage.getItem(key);
        }
      } catch (_) {}
      return _memoryStorage[key] !== undefined ? _memoryStorage[key] : null;
    },
    setItem: function(key, val) {
      var sVal = String(val);
      try {
        if (typeof localStorage !== "undefined" && localStorage && localStorage.setItem) {
          localStorage.setItem(key, sVal);
        }
      } catch (_) {}
      _memoryStorage[key] = sVal;
    },
    removeItem: function(key) {
      try {
        if (typeof localStorage !== "undefined" && localStorage && localStorage.removeItem) {
          localStorage.removeItem(key);
        }
      } catch (_) {}
      delete _memoryStorage[key];
    },
    clear: function() {
      try {
        if (typeof localStorage !== "undefined" && localStorage && localStorage.clear) {
          localStorage.clear();
        }
      } catch (_) {}
      _memoryStorage = {};
    }
  };

  /* ==========================================================================
     1. CONFIGURACIÓN REMOTA DE MONETIZACIÓN (Remote Config Defaults)
     ========================================================================== */
  var MonetizationRemoteConfig = {
    DEFAULTS: {
      enable_lifetime_in_paywall: true,
      enable_app_open_ads: false, // Desactivado por defecto hasta configurar ad units de producción
      app_open_cooldown_hours: 6,
      app_open_min_days: 2,
      app_open_min_sessions: 2,
      price_fallback_lifetime: "9,99 €"
    },

    get: function(key) {
      // 1. Intentar leer desde Firebase Remote Config si está disponible
      try {
        if (typeof window !== "undefined" && window.FirebaseBridge && window.FirebaseBridge.getRemoteValue) {
          var remoteVal = window.FirebaseBridge.getRemoteValue(key);
          if (remoteVal !== null && remoteVal !== undefined && remoteVal !== "") {
            return remoteVal;
          }
        }
      } catch (_) {}

      // 2. Intentar leer override de caché local
      try {
        var cached = StorageBridge.getItem("gazapo_rc_" + key);
        if (cached !== null) {
          if (cached === "true") return true;
          if (cached === "false") return false;
          if (!isNaN(Number(cached))) return Number(cached);
          return cached;
        }
      } catch (_) {}

      // 3. Fallback a los defaults seguros del sistema
      return this.DEFAULTS[key] !== undefined ? this.DEFAULTS[key] : null;
    },

    setOverride: function(key, val) {
      StorageBridge.setItem("gazapo_rc_" + key, String(val));
    }
  };

  /* ==========================================================================
     2. GESTOR DE DERECHOS UNIFICADO (EntitlementManager)
     ========================================================================== */
  var PRODUCT_IDS = {
    LIFETIME: "gazapo_no_ads"
  };

  var EntitlementManager = {
    PRODUCTS: PRODUCT_IDS,

    /**
     * Evalúa si el usuario dispone de derechos Pro / Premium:
     * Pase Vitalicio de por vida (compra única de 9,99 €).
     */
    isPro: function() {
      return this.isLifetimeOwner();
    },

    /**
     * Alias de retrocompatibilidad para todo el código existente que llama a isPremium()
     */
    isPremium: function() {
      return this.isPro();
    },

    /**
     * Consulta si el usuario es dueño del pase de por vida (histórico o nuevo)
     */
    isLifetimeOwner: function() {
      try {
        if (StorageBridge.getItem("gazapo-no-ads") === "1") return true;
        if (StorageBridge.getItem("gazapo-user-no-ads") === "1") return true;
        if (StorageBridge.getItem("gazapo_entitlement_type") === "lifetime") return true;
        if (typeof PERFIL !== "undefined" && PERFIL && (PERFIL.no_ads === 1 || PERFIL.no_ads === true)) return true;
      } catch (_) {}
      return false;
    },

    /**
     * Consulta el estado de suscripción recurrente (eliminadas)
     */
    getActiveSubscription: function() {
      return null;
    },

    /**
     * Devuelve el desglose completo del estado de derechos del usuario
     */
    getEntitlementInfo: function() {
      if (this.isLifetimeOwner()) {
        return {
          isPro: true,
          type: "lifetime",
          productId: PRODUCT_IDS.LIFETIME,
          expiresAt: null,
          isTrial: false,
          label: "Gazapo Pass Vitalicio (De por vida)"
        };
      }

      return {
        isPro: false,
        type: "none",
        productId: null,
        expiresAt: null,
        isTrial: false,
        label: "Usuario Gratuito"
      };
    },

    /**
     * Concede el pase de por vida (compra única)
     */
    grantLifetime: function() {
      StorageBridge.setItem("gazapo-no-ads", "1");
      StorageBridge.setItem("gazapo-user-no-ads", "1");
      StorageBridge.setItem("gazapo_entitlement_type", "lifetime");
      try {
        if (typeof PERFIL !== "undefined" && PERFIL) PERFIL.no_ads = 1;
      } catch (_) {}
      this._notifyListeners();
    },

    /**
     * Concede o renueva una suscripción recurrente (eliminadas: no-op)
     */
    grantSubscription: function() {
      return null;
    },

    /**
     * Revoca los derechos de suscripción
     */
    revokeSubscription: function() {
      StorageBridge.removeItem("gazapo_sub_expires_at");
      StorageBridge.removeItem("gazapo_sub_product_id");
      StorageBridge.removeItem("gazapo_sub_is_trial");
      this._notifyListeners();
    },

    /**
     * Limpia completamente todos los derechos (útil en logout o pruebas)
     */
    resetAll: function() {
      StorageBridge.removeItem("gazapo-no-ads");
      StorageBridge.removeItem("gazapo-user-no-ads");
      StorageBridge.removeItem("gazapo_entitlement_type");
      StorageBridge.removeItem("gazapo_sub_expires_at");
      StorageBridge.removeItem("gazapo_sub_product_id");
      StorageBridge.removeItem("gazapo_sub_is_trial");
      try {
        if (typeof PERFIL !== "undefined" && PERFIL) PERFIL.no_ads = 0;
      } catch (_) {}
      this._notifyListeners();
    },

    _notifyListeners: function() {
      try {
        if (typeof Premium !== "undefined" && Premium.paint) Premium.paint();
        if (typeof Paywall !== "undefined" && Paywall.updateProUI) Paywall.updateProUI();
        if (typeof HomeNavigation !== "undefined" && HomeNavigation.renderArchiveGrid) HomeNavigation.renderArchiveGrid();
      } catch (_) {}
    }
  };

  /* ==========================================================================
     3. CAPA DE FACTURACIÓN (BillingProvider Interface & Implementations)
     ========================================================================== */
  function BillingProvider() {}
  BillingProvider.prototype.init = function() { return Promise.resolve(false); };
  BillingProvider.prototype.getProducts = function() { return Promise.resolve([]); };
  BillingProvider.prototype.getProductPrice = function(productId) { return ""; };
  BillingProvider.prototype.purchase = function(productId) { return Promise.resolve({ ok: false }); };
  BillingProvider.prototype.restorePurchases = function() { return Promise.resolve({ ok: false }); };

  /**
   * Proveedor Nativo (StoreKit en iOS / Google Play Billing en Android vía CdvPurchase)
   */
  function NativeStoreBillingProvider() {
    this._initialized = false;
    this._prices = {};
  }
  NativeStoreBillingProvider.prototype = Object.create(BillingProvider.prototype);

  NativeStoreBillingProvider.prototype.init = function() {
    var self = this;
    if (this._initialized) return Promise.resolve(true);

    return new Promise(function(resolve) {
      try {
        var S = (typeof window !== "undefined" && window.CdvPurchase && window.CdvPurchase.store) ? window.CdvPurchase.store : null;
        if (!S) {
          resolve(false);
          return;
        }

        var P = window.CdvPurchase.Platform;
        var PT = window.CdvPurchase.ProductType;
        var isIos = (typeof window !== "undefined" && window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === "ios");
        var plat = isIos ? P.APPLE_APPSTORE : P.GOOGLE_PLAY;

        // Registrar Pase Vitalicio único
        var toReg = [
          { id: PRODUCT_IDS.LIFETIME, type: PT.NON_CONSUMABLE, platform: plat }
        ];

        S.register(toReg);

        // Listeners para actualizar precios en tiempo real
        S.when().approved(function(tx) {
          self._handleTransaction(tx);
        });

        S.when().receiptsReady(function() {
          self._readStorePrices();
        });

        S.initialize([plat]).then(function() {
          self._initialized = true;
          self._readStorePrices();
          resolve(true);
        }).catch(function() {
          self._readStorePrices();
          resolve(true);
        });
      } catch (err) {
        console.warn("[NativeStoreBillingProvider] Init error:", err);
        resolve(false);
      }
    });
  };

  NativeStoreBillingProvider.prototype._readStorePrices = function() {
    try {
      var S = (typeof window !== "undefined" && window.CdvPurchase && window.CdvPurchase.store) ? window.CdvPurchase.store : null;
      if (!S) return;

      var pid = PRODUCT_IDS.LIFETIME;
      var prod = S.get(pid);
      if (prod) {
        var price = (prod.pricing && prod.pricing.price) ||
                    (prod.offer && prod.offer.pricing && prod.offer.pricing.price) ||
                    (prod.offers && prod.offers[0] && prod.offers[0].pricing && prod.offers[0].pricing.price);
        if (price) {
          this._prices[pid] = String(price).trim();
          StorageBridge.setItem("gazapo_price_" + pid, String(price).trim());
        }
      }
    } catch (_) {}
  };

  NativeStoreBillingProvider.prototype.getProductPrice = function(productId) {
    var pid = productId || PRODUCT_IDS.LIFETIME;
    if (this._prices[pid]) return this._prices[pid];

    var cached = StorageBridge.getItem("gazapo_price_" + pid);
    if (cached) return cached;

    // Fallback configurado por Remote Config
    return MonetizationRemoteConfig.get("price_fallback_lifetime") || "9,99 €";
  };

  NativeStoreBillingProvider.prototype._handleTransaction = function(tx) {
    if (!tx) return;
    EntitlementManager.grantLifetime();

    try {
      if (typeof tx.finish === "function") tx.finish();
    } catch (_) {}
  };

  NativeStoreBillingProvider.prototype.purchase = function(productId) {
    var self = this;
    return new Promise(function(resolve) {
      try {
        var S = (typeof window !== "undefined" && window.CdvPurchase && window.CdvPurchase.store) ? window.CdvPurchase.store : null;
        if (!S) {
          resolve({ ok: false, error: "Store not available" });
          return;
        }

        var prod = S.get(productId);
        var offer = prod ? (prod.getOffer ? prod.getOffer() : (prod.offers && prod.offers[0])) : null;

        if (offer) {
          S.order(offer).then(function(res) {
            resolve({ ok: true, result: res });
          }).catch(function(err) {
            resolve({ ok: false, error: err });
          });
        } else if (prod) {
          S.order(prod).then(function(res) {
            resolve({ ok: true, result: res });
          }).catch(function(err) {
            resolve({ ok: false, error: err });
          });
        } else {
          resolve({ ok: false, error: "Product not found: " + productId });
        }
      } catch (err) {
        resolve({ ok: false, error: err });
      }
    });
  };

  NativeStoreBillingProvider.prototype.restorePurchases = function() {
    return new Promise(function(resolve) {
      try {
        var S = (typeof window !== "undefined" && window.CdvPurchase && window.CdvPurchase.store) ? window.CdvPurchase.store : null;
        if (!S) {
          resolve({ ok: false, error: "Store not available" });
          return;
        }

        S.restorePurchases().then(function() {
          resolve({ ok: true });
        }).catch(function(err) {
          resolve({ ok: false, error: err });
        });
      } catch (err) {
        resolve({ ok: false, error: err });
      }
    });
  };

  /**
   * Adaptador para RevenueCat (pluggable para escalar cuando se habilite bandera)
   */
  function RevenueCatBillingProvider() {
    this._configured = false;
  }
  RevenueCatBillingProvider.prototype = Object.create(BillingProvider.prototype);

  RevenueCatBillingProvider.prototype.init = function(apiKey) {
    var self = this;
    return new Promise(function(resolve) {
      try {
        if (typeof window !== "undefined" && window.Purchases && typeof window.Purchases.configure === "function") {
          window.Purchases.configure({ apiKey: apiKey });
          self._configured = true;
          resolve(true);
        } else {
          resolve(false);
        }
      } catch (_) {
        resolve(false);
      }
    });
  };

  RevenueCatBillingProvider.prototype.purchase = function(productId) {
    if (!this._configured || typeof window === "undefined" || !window.Purchases) {
      return Promise.resolve({ ok: false, error: "RevenueCat not configured" });
    }
    return new Promise(function(resolve) {
      try {
        window.Purchases.purchasePackage({ aPackage: productId }).then(function(res) {
          if (res && res.customerInfo) {
            var ent = res.customerInfo.entitlements && res.customerInfo.entitlements.active;
            if (ent && ent.pro) {
              EntitlementManager.grantLifetime();
            }
          }
          resolve({ ok: true, result: res });
        }).catch(function(err) {
          resolve({ ok: false, error: err });
        });
      } catch (err) {
        resolve({ ok: false, error: err });
      }
    });
  };

  /* ==========================================================================
     4. GESTOR DE ANUNCIOS DE APERTURA (AppOpenAdManager con Guardarraíles Anti-Spam)
     ========================================================================== */
  var AppOpenAdManager = {
    AD_UNITS: {
      TEST: {
        android: "ca-app-pub-3940256099942544/9257395921",
        ios: "ca-app-pub-3940256099942544/5575463023"
      },
      PROD: {
        android: "ca-app-pub-6802971153920288/YOUR_APP_OPEN_ANDROID",
        ios: "ca-app-pub-6802971153920288/YOUR_APP_OPEN_IOS"
      }
    },

    _isShowing: false,
    _lastShownTime: 0,

    /**
     * Evalúa si es seguro y conforme a directrices mostrar un anuncio de apertura.
     * Retorna { canShow: boolean, reason: string }
     */
    canShowAppOpenAd: function(context) {
      context = context || {};

      // 1. Usuarios Pro (Lifetime o Suscripción): JAMÁS ven anuncios de apertura
      if (EntitlementManager.isPro()) {
        return { canShow: false, reason: "user_is_pro" };
      }

      // 2. Control remoto de emergencia: Si Remote Config lo desactiva, no mostrar
      var enabled = MonetizationRemoteConfig.get("enable_app_open_ads");
      if (!enabled) {
        return { canShow: false, reason: "remote_config_disabled" };
      }

      // 3. Exclusión por Deep Link de reto 1v1 o invitación (el jugador debe entrar directo al juego):
      if (context.isDeepLink || context.hasActiveChallenge || context.isChallenge || context.isInvite) {
        return { canShow: false, reason: "context_challenge_direct_play" };
      }

      // 4. Exclusión por Notificación Diaria (debe abrir directo el vídeo sin fricción):
      if (context.isFromNotification) {
        return { canShow: false, reason: "context_notification_direct_play" };
      }

      // 5. Guardarraíl Anti-Spam Día 0 / Día 1 (Solo jugadores fidelizados a partir del día 2-3):
      var firstOpenStr = StorageBridge.getItem("gazapo_first_open_ts");
      var now = Date.now();
      if (!firstOpenStr) {
        // Primera apertura absoluta: registrar timestamp y omitir
        StorageBridge.setItem("gazapo_first_open_ts", String(now));
        return { canShow: false, reason: "day_zero_retention_shield" };
      }

      var firstOpenTs = parseInt(firstOpenStr, 10);
      var daysElapsed = (now - firstOpenTs) / 86400000;
      var minDays = MonetizationRemoteConfig.get("app_open_min_days") || 2;
      if (daysElapsed < minDays) {
        return { canShow: false, reason: "retention_shield_new_user_days" };
      }

      // 6. Guardarraíl de Sesiones Completadas (Mínimo 2 retos completados):
      var sessionsStr = StorageBridge.getItem("gazapo_completed_sessions") || "0";
      var completedSessions = parseInt(sessionsStr, 10) || 0;
      var minSessions = MonetizationRemoteConfig.get("app_open_min_sessions") || 2;
      if (completedSessions < minSessions) {
        return { canShow: false, reason: "retention_shield_completed_sessions" };
      }

      // 7. Cooldown Estricto de 6 Horas entre aperturas:
      var lastShownStr = StorageBridge.getItem("gazapo_last_app_open_ts");
      if (lastShownStr) {
        var lastShown = parseInt(lastShownStr, 10);
        var hoursElapsed = (now - lastShown) / 3600000;
        var cooldownHours = MonetizationRemoteConfig.get("app_open_cooldown_hours") || 6;
        if (hoursElapsed < cooldownHours) {
          return { canShow: false, reason: "cooldown_active" };
        }
      }

      return { canShow: true, reason: "eligible" };
    },

    /**
     * Registra la visualización de un anuncio de apertura
     */
    recordAppOpenAdShown: function() {
      var now = Date.now();
      this._lastShownTime = now;
      StorageBridge.setItem("gazapo_last_app_open_ts", String(now));
    },

    /**
     * Incrementa el contador de sesiones de juego completadas
     */
    recordSessionCompleted: function() {
      var cur = parseInt(StorageBridge.getItem("gazapo_completed_sessions") || "0", 10) || 0;
      StorageBridge.setItem("gazapo_completed_sessions", String(cur + 1));
    },

    /**
     * Registra el arranque de la app si es la primera vez
     */
    recordAppStart: function() {
      if (!StorageBridge.getItem("gazapo_first_open_ts")) {
        StorageBridge.setItem("gazapo_first_open_ts", String(Date.now()));
      }
    }
  };

  return {
    EntitlementManager: EntitlementManager,
    BillingProvider: BillingProvider,
    NativeStoreBillingProvider: NativeStoreBillingProvider,
    RevenueCatBillingProvider: RevenueCatBillingProvider,
    AppOpenAdManager: AppOpenAdManager,
    MonetizationRemoteConfig: MonetizationRemoteConfig,
    StorageBridge: StorageBridge
  };
});
