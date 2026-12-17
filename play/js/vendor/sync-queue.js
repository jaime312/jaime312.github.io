#!/usr/bin/env node
/**
 * Advanced Sync Queue for Caza-Gazapos
 * Implements local queue, deduplication, and batch processing
 * Reduces server load and handles offline scenarios
 */

class SyncQueue {
  constructor() {
    this.queue = [];
    this.isProcessing = false;
    this.maxQueueSize = 1000;
    this.batchSize = 10;
    this.retryAttempts = 0;
    this.maxRetries = 3;
    this.retryDelay = 5000; // 5 seconds
  }

  enqueue(record) {
    if (this.queue.length >= this.maxQueueSize) {
      console.warn('[SyncQueue] Queue full, dropping oldest record');
      this.queue.shift();
    }
    
    // Deduplication: check if record already exists
    const existingIndex = this.queue.findIndex(r => 
      r.video_id === record.video_id && 
      r.timestamp === record.timestamp
    );
    
    if (existingIndex === -1) {
      this.queue.push(record);
      console.log(`[SyncQueue] Enqueued record: ${record.video_id}`);
    }
    
    this.processQueue();
  }

  async processQueue() {
    if (this.isProcessing || this.queue.length === 0) {
      return;
    }

    this.isProcessing = true;

    try {
      // Process in batches
      while (this.queue.length > 0) {
        const batch = this.queue.splice(0, this.batchSize);
        const success = await this.sendBatch(batch);
        
        if (!success) {
          // Re-add batch to front of queue
          this.queue.unshift(...batch);
          this.retryAttempts++;
          
          if (this.retryAttempts >= this.maxRetries) {
            console.error('[SyncQueue] Max retries reached, queue paused');
            this.retryAttempts = 0;
            break;
          }
          
          console.log(`[SyncQueue] Retry ${this.retryAttempts}/${this.maxRetries} in ${this.retryDelay}ms`);
          await new Promise(resolve => setTimeout(resolve, this.retryDelay));
          this.retryDelay *= 2; // Exponential backoff
          continue;
        }
        
        this.retryAttempts = 0;
        this.retryDelay = 5000;
        
        // Add jitter to prevent thundering herd
        await new Promise(resolve => setTimeout(resolve, Math.random() * 1000));
      }
    } catch (error) {
      console.error('[SyncQueue] Process queue error:', error);
    } finally {
      this.isProcessing = false;
    }
  }

  async sendBatch(batch) {
    try {
      const endpoint = getApiUrl('api/user/sync');
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 5000);
      
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gazapo-Key': GAZAPO_APP_KEY
        },
        body: JSON.stringify({ records: batch }),
        signal: ctl.signal
      });
      
      clearTimeout(to);
      
      if (res.ok) {
        const data = await res.json();
        return data.ok;
      }
      
      if (res.status === 429) {
        console.warn('[SyncQueue] Rate limited, backing off');
        return false;
      }
      
      return false;
    } catch (error) {
      console.error('[SyncQueue] Send batch error:', error);
      return false;
    }
  }

  getQueueSize() {
    return this.queue.length;
  }

  clearQueue() {
    this.queue = [];
    console.log('[SyncQueue] Queue cleared');
  }
}

// Export for use in index.html
window.SyncQueue = SyncQueue;
