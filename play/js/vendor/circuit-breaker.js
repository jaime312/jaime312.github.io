#!/usr/bin/env node
/**
 * Circuit Breaker Pattern for Caza-Gazapos
 * Prevents cascading failures when backend is under load
 */

class CircuitBreaker {
  constructor(options = {}) {
    this.threshold = options.threshold || 5; // Failures before opening
    this.timeout = options.timeout || 60000; // 60 seconds before trying again
    this.window = options.window || 10000; // 10 second window
    this.state = 'closed'; // closed, open, half-open
    this.failures = [];
    this.nextAttempt = 0;
    this.degradationLevel = options.degradationLevel || 0; // 0 = full, 1 = partial, 2 = offline
  }

  async execute(fn) {
    if (this.state === 'open') {
      if (Date.now() < this.nextAttempt) {
        throw new Error('Circuit breaker is OPEN');
      }
      this.state = 'half-open';
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  onSuccess() {
    this.failures = [];
    if (this.state === 'half-open') {
      this.state = 'closed';
    }
    this.degradationLevel = 0; // Reset degradation on success
  }

  onFailure() {
    const now = Date.now();
    this.failures.push(now);
    
    // Clean old failures outside window
    this.failures = this.failures.filter(f => now - f < this.window);
    
    if (this.failures.length >= this.threshold) {
      this.state = 'open';
      this.nextAttempt = Date.now() + this.timeout;
      this.degradationLevel = Math.min(this.degradationLevel + 1, 2);
      console.error(`[CircuitBreaker] Circuit OPEN (degradation level: ${this.degradationLevel})`);
    }
  }

  getState() {
    return this.state;
  }

  getFailures() {
    return this.failures.length;
  }

  getDegradationLevel() {
    return this.degradationLevel;
  }

  shouldDegrade() {
    return this.degradationLevel > 0;
  }
}

// Create circuit breakers for different services
const apiCircuitBreaker = new CircuitBreaker({
  threshold: 5,
  timeout: 60000,
  window: 10000
});

const catalogCircuitBreaker = new CircuitBreaker({
  threshold: 3,
  timeout: 30000,
  window: 5000
});

const syncCircuitBreaker = new CircuitBreaker({
  threshold: 10,
  timeout: 120000,
  window: 30000
});

// Global circuit breaker for all requests
const globalCircuitBreaker = new CircuitBreaker({
  threshold: 20,
  timeout: 60000,
  window: 20000
});

// Export for use in index.html
window.CircuitBreaker = CircuitBreaker;
window.apiCircuitBreaker = apiCircuitBreaker;
window.catalogCircuitBreaker = catalogCircuitBreaker;
window.syncCircuitBreaker = syncCircuitBreaker;
window.globalCircuitBreaker = globalCircuitBreaker;
