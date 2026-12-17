#!/usr/bin/env node
/**
 * Health Check and Graceful Degradation for Caza-Gazapos
 * Prevents app crashes when backend is down or slow
 */

class HealthCheck {
  constructor() {
    this.services = {
      api: { status: 'unknown', lastCheck: 0, failures: 0 },
      catalog: { status: 'unknown', lastCheck: 0, failures: 0 },
      sync: { status: 'unknown', lastCheck: 0, failures: 0 }
    };
    this.checkInterval = 30000; // 30 seconds
    this.maxFailures = 3;
  }

  async checkAPI() {
    try {
      const response = await fetch(getApiUrl('api/status'), {
        signal: AbortSignal.timeout(3000)
      });
      
      if (response.ok) {
        this.services.api.status = 'healthy';
        this.services.api.failures = 0;
      } else {
        this.services.api.status = 'degraded';
        this.services.api.failures++;
      }
    } catch (error) {
      this.services.api.status = 'down';
      this.services.api.failures++;
    }
    
    this.services.api.lastCheck = Date.now();
    return this.services.api.status;
  }

  async checkCatalog() {
    try {
      const response = await fetch(CF_CATALOG_URL, {
        signal: AbortSignal.timeout(5000)
      });
      
      if (response.ok) {
        this.services.catalog.status = 'healthy';
        this.services.catalog.failures = 0;
      } else {
        this.services.catalog.status = 'degraded';
        this.services.catalog.failures++;
      }
    } catch (error) {
      this.services.catalog.status = 'down';
      this.services.catalog.failures++;
    }
    
    this.services.catalog.lastCheck = Date.now();
    return this.services.catalog.status;
  }

  isServiceHealthy(service) {
    const s = this.services[service];
    if (!s) return false;
    return s.status === 'healthy' && s.failures < this.maxFailures;
  }

  isServiceDown(service) {
    const s = this.services[service];
    if (!s) return false;
    return s.status === 'down' || s.failures >= this.maxFailures;
  }

  getStatus() {
    return {
      api: this.services.api.status,
      catalog: this.services.catalog.status,
      sync: this.services.sync.status,
      overall: this.getOverallStatus()
    };
  }

  getOverallStatus() {
    const statuses = Object.values(this.services).map(s => s.status);
    if (statuses.every(s => s === 'healthy')) return 'healthy';
    if (statuses.some(s => s === 'down')) return 'degraded';
    return 'warning';
  }

  startPeriodicChecks() {
    // DESACTIVADO por ahorro (2026-09-27): el polling cada 30s (api/status +
    // catálogo entero por usuario) no aporta nada — la app ya degrada con
    // gracia. Se conservan checkAPI/checkCatalog para uso manual.
    return;
  }
}

// Export for use in index.html
window.HealthCheck = HealthCheck;
