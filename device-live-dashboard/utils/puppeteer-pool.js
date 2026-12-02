/**
 * Puppeteer Browser Pool Manager
 * Maintains reusable browser instances to eliminate startup overhead
 */

class BrowserPool {
    constructor(options = {}) {
        this.maxInstances = options.maxInstances || 2;
        this.idleTimeout = options.idleTimeout || 60000; // 60 seconds
        this.pool = [];
        this.queue = [];
        this.isShuttingDown = false;
    }

    /**
     * Get a browser instance from the pool
     * @returns {Promise<Object>} Browser instance
     */
    async acquire() {
        if (this.isShuttingDown) {
            throw new Error('Browser pool is shutting down');
        }

        // Try to find an available browser
        const availableBrowser = this.pool.find(b => !b.inUse && b.browser);

        if (availableBrowser) {
            availableBrowser.inUse = true;
            availableBrowser.lastUsed = Date.now();
            clearTimeout(availableBrowser.idleTimer);
            return availableBrowser.browser;
        }

        // Create new browser if under limit
        if (this.pool.length < this.maxInstances) {
            const browserInstance = await this._createBrowser();
            return browserInstance.browser;
        }

        // Wait for a browser to become available
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                const index = this.queue.indexOf(queueItem);
                if (index > -1) this.queue.splice(index, 1);
                reject(new Error('Browser pool timeout - no browser available'));
            }, 30000); // 30 second timeout

            const queueItem = { resolve, reject, timeout };
            this.queue.push(queueItem);
        });
    }

    /**
     * Return a browser instance to the pool
     * @param {Object} browser - Browser instance to release
     */
    async release(browser) {
        const browserInstance = this.pool.find(b => b.browser === browser);

        if (!browserInstance) {
            console.warn('Attempted to release unknown browser instance');
            return;
        }

        browserInstance.inUse = false;
        browserInstance.lastUsed = Date.now();

        // Check if there are queued requests
        if (this.queue.length > 0) {
            const queueItem = this.queue.shift();
            clearTimeout(queueItem.timeout);
            browserInstance.inUse = true;
            queueItem.resolve(browser);
            return;
        }

        // Set idle timeout to close browser if not used
        browserInstance.idleTimer = setTimeout(async () => {
            await this._closeBrowser(browserInstance);
        }, this.idleTimeout);
    }

    /**
     * Create a new browser instance
     * @private
     */
    async _createBrowser() {
        const puppeteer = (await import('puppeteer')).default;

        const browser = await puppeteer.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--disable-software-rasterizer',
                '--disable-extensions'
            ]
        });

        const browserInstance = {
            browser,
            inUse: true,
            lastUsed: Date.now(),
            createdAt: Date.now(),
            idleTimer: null
        };

        this.pool.push(browserInstance);
        console.log(`[BrowserPool] Created new browser instance (${this.pool.length}/${this.maxInstances})`);

        return browserInstance;
    }

    /**
     * Close a specific browser instance
     * @private
     */
    async _closeBrowser(browserInstance) {
        const index = this.pool.indexOf(browserInstance);
        if (index === -1) return;

        try {
            clearTimeout(browserInstance.idleTimer);
            await browserInstance.browser.close();
            this.pool.splice(index, 1);
            console.log(`[BrowserPool] Closed idle browser instance (${this.pool.length}/${this.maxInstances})`);
        } catch (error) {
            console.error('[BrowserPool] Error closing browser:', error);
        }
    }

    /**
     * Gracefully shutdown all browser instances
     */
    async shutdown() {
        console.log('[BrowserPool] Shutting down...');
        this.isShuttingDown = true;

        // Reject all queued requests
        this.queue.forEach(queueItem => {
            clearTimeout(queueItem.timeout);
            queueItem.reject(new Error('Browser pool shutting down'));
        });
        this.queue = [];

        // Close all browser instances
        const closePromises = this.pool.map(async (browserInstance) => {
            try {
                clearTimeout(browserInstance.idleTimer);
                await browserInstance.browser.close();
            } catch (error) {
                console.error('[BrowserPool] Error closing browser during shutdown:', error);
            }
        });

        await Promise.all(closePromises);
        this.pool = [];
        console.log('[BrowserPool] Shutdown complete');
    }

    /**
     * Get pool statistics
     */
    getStats() {
        return {
            total: this.pool.length,
            inUse: this.pool.filter(b => b.inUse).length,
            available: this.pool.filter(b => !b.inUse).length,
            queued: this.queue.length,
            maxInstances: this.maxInstances
        };
    }
}

// Create singleton instance
const browserPool = new BrowserPool({
    maxInstances: 2,
    idleTimeout: 60000
});

// Graceful shutdown on process termination
process.on('SIGINT', async () => {
    console.log('\n[BrowserPool] Received SIGINT, shutting down gracefully...');
    await browserPool.shutdown();
    process.exit(0);
});

process.on('SIGTERM', async () => {
    console.log('\n[BrowserPool] Received SIGTERM, shutting down gracefully...');
    await browserPool.shutdown();
    process.exit(0);
});

export default browserPool;
