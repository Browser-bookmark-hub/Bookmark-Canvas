// Shared FaviconCache & Icon Resolution Service (used by history.html and window_marker.html)
function _getFaviconExtensionApi() {
    if (typeof browserAPI !== 'undefined' && browserAPI) return browserAPI;
    if (typeof chrome !== 'undefined' && chrome) return chrome;
    if (typeof browser !== 'undefined' && browser) return browser;
    return null;
}

class BoundedLruMap extends Map {
    constructor(maxEntries = 4000) {
        super();
        const normalized = Number(maxEntries);
        this.maxEntries = Number.isFinite(normalized) ? Math.max(100, Math.floor(normalized)) : 4000;
    }

    _trimToLimit() {
        while (this.size > this.maxEntries) {
            const oldestKey = this.keys().next().value;
            if (oldestKey === undefined) break;
            super.delete(oldestKey);
        }
    }

    set(key, value) {
        if (super.has(key)) {
            super.delete(key);
        }
        super.set(key, value);
        this._trimToLimit();
        return this;
    }

    get(key) {
        if (!super.has(key)) return undefined;
        const value = super.get(key);
        super.delete(key);
        super.set(key, value);
        return value;
    }
}

// Favicon 缓存管理（持久化 + 失败缓存）
const FaviconCache = {
    db: null,
    dbName: 'BookmarkFaviconCache',
    dbVersion: 1,
    storeName: 'favicons',
    failureStoreName: 'failures',
    failureTtlMs: 60000,
    requestTimeoutMs: 2200,
    maxFetchedBytes: 512 * 1024,
    minFaviconDimensionPx: 16,
    minFallbackFaviconDimensionPx: 16,
    minTerminalFallbackFaviconDimensionPx: 16,
    browserFaviconSizeCandidates: [16, 32, 64, 96, 128],
    publicFaviconSizeCandidates: [64, 96, 128, 192, 256],
    googleS2SizeCandidates: [64, 128],
    cravatarSizeCandidates: [64, 128],
    domesticBranchProbeWindowSize: 12,
    domesticBranchHardFailureThreshold: 8,
    domesticBranchConsecutiveHardFailureThreshold: 5,
    networkBranchMode: 'overseas',
    networkBranchLocked: false,
    networkBranchPendingReevaluation: true,
    networkBranchWindow: [],
    networkBranchHardFailureCount: 0,
    networkBranchConsecutiveHardFailureCount: 0,
    networkBranchLastReevaluationAt: 0,
    networkBranchReevaluationCooldownMs: 300000,
    networkBranchSwitchReason: '',
    networkBranchLastReevaluationReason: '',
    cacheQualityVersion: 9,
    cacheQualityVersionKey: 'bb_favicon_quality_version',
    firstInstallFastPathKey: 'bb_favicon_first_install_fast_path_done',
    firstInstallSkipDbReadsRemaining: 0,
    memoryCache: new BoundedLruMap(4000), // {hostname: faviconDataUrl}
    dimensionCache: new BoundedLruMap(3000), // {faviconDataUrl: {width, height}}
    visualProfileCache: new BoundedLruMap(3000), // {faviconDataUrl: visual profile}
    failureCache: new BoundedLruMap(4000), // {hostname: timestamp}
    cravatarDefaultIconSha256: '2e30ff33270fd8687b0eb4d12652bfd967f23975f158bf8da93bece2ba4ab947',
    cravatarDefaultIconBytes: 492,
    cravatarDefaultCheckCache: new BoundedLruMap(1200), // {dataUrl: boolean}
    pendingRequests: new Map(), // inflight(hostname) 请求去重

    scheduleIdleCleanup() {
        try {
            if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
                window.requestIdleCallback(() => this.checkAndEvictOldest(), { timeout: 5000 });
            } else {
                setTimeout(() => this.checkAndEvictOldest(), 2000);
            }
        } catch (_) { }
    },

    // 初始化 IndexedDB
    async init() {
        if (this.db) return;

        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.dbVersion);

            request.onerror = () => {
                reject(request.error);
            };

            request.onsuccess = () => {
                this.db = request.result;
                Promise.resolve()
                    .then(() => this._ensureQualityCacheVersion())
                    .then(() => this._initializeFirstInstallFastPath())
                    .catch(() => {
                        // ignore init errors
                    })
                    .finally(() => {
                        resolve();
                        // 触发容量检查与超限淘汰
                        this.scheduleIdleCleanup();
                    });
            };

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // 创建成功缓存的存储
                if (!db.objectStoreNames.contains(this.storeName)) {
                    const store = db.createObjectStore(this.storeName, { keyPath: 'domain' });
                    store.createIndex('timestamp', 'timestamp', { unique: false });
                }

                // 创建失败缓存的存储
                if (!db.objectStoreNames.contains(this.failureStoreName)) {
                    const failureStore = db.createObjectStore(this.failureStoreName, { keyPath: 'domain' });
                    failureStore.createIndex('timestamp', 'timestamp', { unique: false });
                }
            };
        });
    },

    async _countStoreEntries(storeName) {
        if (!this.db) return 0;
        return new Promise((resolve) => {
            try {
                const tx = this.db.transaction([storeName], 'readonly');
                const req = tx.objectStore(storeName).count();
                req.onsuccess = () => resolve(Number(req.result) || 0);
                req.onerror = () => resolve(0);
            } catch (_) {
                resolve(0);
            }
        });
    },

    async _initializeFirstInstallFastPath() {
        let alreadyHandled = false;
        try {
            alreadyHandled = localStorage.getItem(this.firstInstallFastPathKey) === '1';
        } catch (_) {
            alreadyHandled = false;
        }

        if (alreadyHandled) {
            this.firstInstallSkipDbReadsRemaining = 0;
            return;
        }

        const [faviconCount, failureCount] = await Promise.all([
            this._countStoreEntries(this.storeName),
            this._countStoreEntries(this.failureStoreName)
        ]);

        // 仅首次安装：当持久化缓存完全为空时，仅跳过第 1 次 DB 读取。
        this.firstInstallSkipDbReadsRemaining = (faviconCount === 0 && failureCount === 0) ? 1 : 0;

        try {
            localStorage.setItem(this.firstInstallFastPathKey, '1');
        } catch (_) {
            // ignore
        }
    },

    async _ensureQualityCacheVersion() {
        const currentVersion = Number(this.cacheQualityVersion) || 1;
        let storedVersion = 0;

        try {
            storedVersion = Number(localStorage.getItem(this.cacheQualityVersionKey) || 0);
            if (!Number.isFinite(storedVersion)) storedVersion = 0;
        } catch (_) {
            storedVersion = 0;
        }

        if (storedVersion >= currentVersion) {
            return;
        }

        this.memoryCache.clear();
        this.dimensionCache.clear();
        this.visualProfileCache.clear();
        this.failureCache.clear();
        this.cravatarDefaultCheckCache.clear();

        if (this.db) {
            await new Promise((resolve) => {
                try {
                    const tx = this.db.transaction([this.storeName, this.failureStoreName], 'readwrite');
                    tx.objectStore(this.storeName).clear();
                    tx.objectStore(this.failureStoreName).clear();
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => resolve();
                    tx.onabort = () => resolve();
                } catch (_) {
                    resolve();
                }
            });
        }

        try {
            localStorage.setItem(this.cacheQualityVersionKey, String(currentVersion));
        } catch (_) {
            // ignore
        }
    },

    // 检查URL是否为本地/内网/明显无效
    isInvalidUrl(url) {
        if (!url || typeof url !== 'string') return true;

        try {
            const urlObj = new URL(url);
            const hostname = urlObj.hostname.toLowerCase();

            // 本地地址
            if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
                return true;
            }

            // 内网地址
            if (hostname.match(/^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/)) {
                return true;
            }

            // .local 域名
            if (hostname.endsWith('.local')) {
                return true;
            }

            // 文件协议等
            if (!url.startsWith('http://') && !url.startsWith('https://')) {
                return true;
            }

            return false;
        } catch (e) {
            return true;
        }
    },

    isStoredFaviconData(dataUrl) {
        return typeof dataUrl === 'string' && dataUrl.startsWith('data:image/');
    },

    _getHostnameKey(urlOrHostname) {
        if (!urlOrHostname || typeof urlOrHostname !== 'string') return '';
        const raw = String(urlOrHostname).trim();
        if (!raw) return '';

        if (raw.includes('://')) {
            try {
                return (new URL(raw).hostname || '').toLowerCase().replace(/\.$/, '');
            } catch (_) {
                return '';
            }
        }

        return raw.toLowerCase().replace(/\.$/, '');
    },

    _markFailureDomain(domain, timestamp = Date.now()) {
        const hostname = this._getHostnameKey(domain);
        if (!hostname) return;
        const ts = Number(timestamp) || Date.now();
        this.failureCache.set(hostname, ts);
    },

    _clearFailureDomain(domain) {
        const hostname = this._getHostnameKey(domain);
        if (!hostname) return;
        this.failureCache.delete(hostname);
    },

    _isFailureDomainActive(domain) {
        const hostname = this._getHostnameKey(domain);
        if (!hostname) return false;
        const ts = Number(this.failureCache.get(hostname) || 0);
        if (!ts) return false;
        if ((Date.now() - ts) < this.failureTtlMs) {
            return true;
        }
        this.failureCache.delete(hostname);
        return false;
    },

    // 从缓存获取favicon
    async get(url, options = {}) {
        if (this.isInvalidUrl(url)) {
            return null;
        }

        try {
            const domain = this._getHostnameKey(url);
            if (!domain) return null;
            const ignoreFailureCache = options && options.ignoreFailureCache === true;

            // 检查失败缓存
            if (!ignoreFailureCache && this._isFailureDomainActive(domain)) {
                return 'failed';
            }

            // 检查内存缓存
            if (this.memoryCache.has(domain)) {
                return this.memoryCache.get(domain);
            }

            // 首次安装快速路径：仅第 1 次读取跳过 IndexedDB，后续恢复正常。
            if (this.firstInstallSkipDbReadsRemaining > 0) {
                this.firstInstallSkipDbReadsRemaining -= 1;
                return null;
            }

            // 从 IndexedDB 读取
            if (!this.db) await this.init();

            return new Promise((resolve) => {
                const transaction = this.db.transaction([this.storeName, this.failureStoreName], 'readonly');

                // 先检查失败缓存
                const failureStore = transaction.objectStore(this.failureStoreName);
                const failureRequest = failureStore.get(domain);

                failureRequest.onsuccess = () => {
                    if (!ignoreFailureCache && failureRequest.result) {
                        // 检查失败缓存是否过期（默认 24 小时）
                        const age = Date.now() - failureRequest.result.timestamp;
                        if (age < this.failureTtlMs) {
                            this._markFailureDomain(domain, failureRequest.result.timestamp);
                            resolve('failed');
                            return;
                        }
                    }

                    // 检查成功缓存
                    const store = transaction.objectStore(this.storeName);
                    const request = store.get(domain);

                    request.onsuccess = () => {
                        if (request.result && this.isStoredFaviconData(request.result.dataUrl)) {
                            // 永久缓存，不检查过期（只有删除书签时才删除缓存）
                            this.memoryCache.set(domain, request.result.dataUrl);
                            resolve(request.result.dataUrl);
                        } else if (request.result) {
                            try {
                                const cleanupTx = this.db.transaction([this.storeName], 'readwrite');
                                cleanupTx.objectStore(this.storeName).delete(domain);
                            } catch (_) {
                                // ignore
                            }
                            resolve(null);
                        } else {
                            resolve(null);
                        }
                    };

                    request.onerror = () => resolve(null);
                };

                failureRequest.onerror = () => resolve(null);
            });
        } catch (e) {
            return null;
        }
    },

    // 保存favicon到缓存
    async save(url, dataUrl) {
        if (this.isInvalidUrl(url) || !this.isStoredFaviconData(dataUrl)) return;

        try {
            const domain = this._getHostnameKey(url);
            if (!domain) return;

            // 更新内存缓存
            this.memoryCache.set(domain, dataUrl);

            // 保存到 IndexedDB
            if (!this.db) await this.init();

            const transaction = this.db.transaction([this.storeName], 'readwrite');
            const store = transaction.objectStore(this.storeName);

            store.put({
                domain: domain,
                dataUrl: dataUrl,
                timestamp: Date.now()
            });

            // 从失败缓存中移除（如果存在）
            this._clearFailureDomain(domain);
            this.removeFailure(domain);

        } catch (e) {
            // 静默处理
        }
    },

    // 记录失败
    async saveFailure(url) {
        if (this.isInvalidUrl(url)) return;

        try {
            const domain = this._getHostnameKey(url);
            if (!domain) return;

            // 更新内存缓存
            this._markFailureDomain(domain);

            // 保存到 IndexedDB
            if (!this.db) await this.init();

            const transaction = this.db.transaction([this.failureStoreName], 'readwrite');
            const store = transaction.objectStore(this.failureStoreName);

            store.put({
                domain: domain,
                timestamp: Date.now()
            });

        } catch (e) {
            // 静默处理
        }
    },

    // 检查图标缓存容量并淘汰最老的数据，保证不超过 2000 个域名
    async checkAndEvictOldest() {
        try {
            if (!this.db) await this.init();

            const transaction = this.db.transaction([this.storeName], 'readwrite');
            const store = transaction.objectStore(this.storeName);

            const countRequest = store.count();
            countRequest.onsuccess = () => {
                const count = countRequest.result;
                if (count < 2000) return; // 没到 2000 个域名，不进行任何处理

                const deleteCount = 500; // 超限后淘汰最老的 500 个
                const index = store.index('timestamp');
                const cursorRequest = index.openCursor(null, 'next'); // 按时间戳升序遍历（最老的最先）

                let evicted = 0;
                cursorRequest.onsuccess = (event) => {
                    const cursor = event.target.result;
                    if (cursor && evicted < deleteCount) {
                        const domain = cursor.value.domain;
                        this.memoryCache.delete(domain);
                        cursor.delete();
                        evicted++;
                        cursor.continue();
                    }
                };
            };
        } catch (_) {
            // 静默处理
        }
    },

    // 移除失败记录（当URL被修改时）
    async removeFailure(domain) {
        try {
            const hostname = this._getHostnameKey(domain);
            if (!hostname) return;
            if (!this.db) await this.init();

            const transaction = this.db.transaction([this.failureStoreName], 'readwrite');
            const store = transaction.objectStore(this.failureStoreName);
            store.delete(hostname);
        } catch (e) {
            // 静默失败
        }
    },

    // 清除特定URL的缓存（用于书签URL修改时）
    async clear(url) {
        if (this.isInvalidUrl(url)) return;

        try {
            const domain = this._getHostnameKey(url);
            if (!domain) return;

            // 清除内存缓存
            this.memoryCache.delete(domain);
            this.dimensionCache.clear();
            this.visualProfileCache.clear();
            this._clearFailureDomain(domain);

            // 清除 IndexedDB
            if (!this.db) await this.init();

            const transaction = this.db.transaction([this.storeName, this.failureStoreName], 'readwrite');
            transaction.objectStore(this.storeName).delete(domain);
            transaction.objectStore(this.failureStoreName).delete(domain);

        } catch (e) {
            // 静默处理
        }
    },

    async getDataUrlDimensions(dataUrl) {
        if (!this.isStoredFaviconData(dataUrl)) return null;
        if (this.dimensionCache.has(dataUrl)) {
            return this.dimensionCache.get(dataUrl);
        }

        return new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                const width = Number(img.naturalWidth || img.width || 0);
                const height = Number(img.naturalHeight || img.height || 0);
                if (width > 0 && height > 0) {
                    const dimensions = { width, height };
                    this.dimensionCache.set(dataUrl, dimensions);
                    resolve(dimensions);
                    return;
                }
                resolve(null);
            };
            img.onerror = () => resolve(null);
            img.src = dataUrl;
        });
    },

    async isDataUrlAtLeast(dataUrl, minDimensionPx = 1) {
        const min = Math.max(1, Number(minDimensionPx) || 1);
        if (!this.isStoredFaviconData(dataUrl)) return false;
        const dimensions = await this.getDataUrlDimensions(dataUrl);
        if (!dimensions) return false;
        return Number(dimensions.width) >= min && Number(dimensions.height) >= min;
    },

    async getDataUrlVisualProfile(dataUrl) {
        if (!this.isStoredFaviconData(dataUrl)) return null;
        if (this.visualProfileCache.has(dataUrl)) {
            return this.visualProfileCache.get(dataUrl);
        }

        const profile = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                const width = Number(img.naturalWidth || img.width || 0);
                const height = Number(img.naturalHeight || img.height || 0);
                if (width <= 0 || height <= 0) {
                    resolve(null);
                    return;
                }

                try {
                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) {
                        resolve({
                            width,
                            height,
                            minDimension: Math.min(width, height),
                            sampleCount: 0,
                            transparentRatio: 0,
                            whiteOpaqueRatio: 0,
                            nearWhiteOpaqueRatio: 0
                        });
                        return;
                    }
                    ctx.drawImage(img, 0, 0);
                    const pixels = ctx.getImageData(0, 0, width, height).data;

                    const step = Math.max(1, Math.floor(Math.min(width, height) / 64));
                    let sampleCount = 0;
                    let transparentCount = 0;
                    let whiteOpaqueCount = 0;
                    let nearWhiteOpaqueCount = 0;

                    for (let y = 0; y < height; y += step) {
                        for (let x = 0; x < width; x += step) {
                            const idx = ((y * width) + x) * 4;
                            const r = pixels[idx];
                            const g = pixels[idx + 1];
                            const b = pixels[idx + 2];
                            const a = pixels[idx + 3];
                            sampleCount += 1;

                            if (a <= 8) {
                                transparentCount += 1;
                                continue;
                            }

                            if (a >= 245) {
                                if (r >= 250 && g >= 250 && b >= 250) {
                                    whiteOpaqueCount += 1;
                                }
                                if (r >= 240 && g >= 240 && b >= 240) {
                                    nearWhiteOpaqueCount += 1;
                                }
                            }
                        }
                    }

                    resolve({
                        width,
                        height,
                        minDimension: Math.min(width, height),
                        sampleCount,
                        transparentRatio: sampleCount > 0 ? (transparentCount / sampleCount) : 0,
                        whiteOpaqueRatio: sampleCount > 0 ? (whiteOpaqueCount / sampleCount) : 0,
                        nearWhiteOpaqueRatio: sampleCount > 0 ? (nearWhiteOpaqueCount / sampleCount) : 0
                    });
                } catch (_) {
                    resolve({
                        width,
                        height,
                        minDimension: Math.min(width, height),
                        sampleCount: 0,
                        transparentRatio: 0,
                        whiteOpaqueRatio: 0,
                        nearWhiteOpaqueRatio: 0
                    });
                }
            };
            img.onerror = () => resolve(null);
            img.src = dataUrl;
        });

        if (profile) {
            this.visualProfileCache.set(dataUrl, profile);
        }
        return profile;
    },

    _decodeBase64DataUrlBytes(dataUrl = '') {
        if (!this.isStoredFaviconData(dataUrl)) return null;
        const commaIndex = dataUrl.indexOf(',');
        if (commaIndex <= 0) return null;
        const header = String(dataUrl.slice(0, commaIndex)).toLowerCase();
        if (!header.includes(';base64')) return null;
        const encoded = dataUrl.slice(commaIndex + 1);
        if (!encoded) return null;
        try {
            const binary = atob(encoded);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) {
                bytes[i] = binary.charCodeAt(i);
            }
            return bytes;
        } catch (_) {
            return null;
        }
    },

    async _computeSha256HexFromBytes(bytes) {
        try {
            if (!(bytes instanceof Uint8Array) || bytes.byteLength <= 0) return '';
            if (!globalThis.crypto || !globalThis.crypto.subtle || typeof globalThis.crypto.subtle.digest !== 'function') {
                return '';
            }
            const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
            const view = new Uint8Array(digest);
            return Array.from(view).map((value) => value.toString(16).padStart(2, '0')).join('');
        } catch (_) {
            return '';
        }
    },

    _hasPngSignature(bytes) {
        if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) return false;
        const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        for (let i = 0; i < pngSig.length; i += 1) {
            if (bytes[i] !== pngSig[i]) return false;
        }
        return true;
    },

    async _isCravatarDefaultIconDataUrl(dataUrl = '') {
        if (!this.isStoredFaviconData(dataUrl)) return false;
        const cached = this.cravatarDefaultCheckCache.get(dataUrl);
        if (typeof cached === 'boolean') return cached;

        let isDefault = false;
        const bytes = this._decodeBase64DataUrlBytes(dataUrl);
        if (bytes && bytes.byteLength > 0) {
            if (bytes.byteLength === Number(this.cravatarDefaultIconBytes) && this._hasPngSignature(bytes)) {
                const hash = await this._computeSha256HexFromBytes(bytes);
                const expected = String(this.cravatarDefaultIconSha256 || '').toLowerCase();
                if (hash && expected && hash === expected) {
                    isDefault = true;
                }
            }
        }

        this.cravatarDefaultCheckCache.set(dataUrl, isDefault);
        return isDefault;
    },

    _classifyFaviconSource(sourceUrl = '') {
        const safe = String(sourceUrl || '');
        if (safe.includes('icons.duckduckgo.com/ip3/')) return 'duckduckgo';
        if (safe.includes('faviconV2?client=SOCIAL')) return 'gstatic';
        if (safe.includes('cn.cravatar.com/favicon/')) return 'cravatar';
        if (safe.includes('google.com/s2/favicons')) return 'google-s2';
        if (safe.includes('/_favicon/')) return 'browser';
        return 'other';
    },

    _getSourceTimeoutMs(sourceUrl = '', minDimensionPx = this.minFaviconDimensionPx) {
        const sourceKind = this._classifyFaviconSource(sourceUrl);
        const baseTimeout = Math.max(500, Number(this.requestTimeoutMs) || 2200);

        if (sourceKind === 'duckduckgo') return Math.min(baseTimeout, 1200);
        if (sourceKind === 'google-s2') return Math.min(baseTimeout, 1300);
        if (sourceKind === 'gstatic') return Math.min(baseTimeout, 1500);
        if (sourceKind === 'cravatar') return Math.min(baseTimeout, 1200);
        if (sourceKind === 'browser') return Math.min(baseTimeout, 1000);
        return baseTimeout;
    },

    _isWhitePlateProfile(profile) {
        if (!profile || typeof profile !== 'object') return false;
        const nearWhite = Number(profile.nearWhiteOpaqueRatio || 0);
        const transparent = Number(profile.transparentRatio || 0);
        return nearWhite >= 0.22 && transparent <= 0.10;
    },

    _isTransparentPreferredProfile(profile) {
        if (!profile || typeof profile !== 'object') return false;
        const transparent = Number(profile.transparentRatio || 0);
        return transparent >= 0.04;
    },

    _scoreFaviconCandidate(profile, sourceKind = '') {
        if (!profile || typeof profile !== 'object') return -Infinity;
        const minDimension = Math.max(0, Number(profile.minDimension || 0));
        const transparentRatio = Math.max(0, Math.min(1, Number(profile.transparentRatio || 0)));
        const nearWhiteRatio = Math.max(0, Math.min(1, Number(profile.nearWhiteOpaqueRatio || 0)));

        let score = 0;
        score += Math.min(200, minDimension);
        score += transparentRatio * 60;
        score -= nearWhiteRatio * 90;

        if (sourceKind === 'duckduckgo') score += 8;
        else if (sourceKind === 'gstatic') score += 4;
        else if (sourceKind === 'google-s2') score += 3;
        else if (sourceKind === 'cravatar') score += 2;
        else if (sourceKind === 'browser') score += 1;

        return score;
    },

    async _buildFaviconCandidate(dataUrl, sourceUrl, minDimensionPx, options = {}) {
        if (!this.isStoredFaviconData(dataUrl)) return null;
        const dimensions = await this.getDataUrlDimensions(dataUrl);
        if (!dimensions) return null;

        const minDimension = Math.max(0, Math.min(
            Number(dimensions.width) || 0,
            Number(dimensions.height) || 0
        ));
        const reachedMin = minDimension >= Math.max(1, Number(minDimensionPx) || 1);
        const sourceKind = this._classifyFaviconSource(sourceUrl);
        const includeVisualProfile = !!(options && options.includeVisualProfile === true);

        let profile = null;
        let isWhitePlate = false;
        let score = minDimension;

        if (includeVisualProfile) {
            profile = await this.getDataUrlVisualProfile(dataUrl);
            if (profile) {
                isWhitePlate = this._isWhitePlateProfile(profile);
                score = this._scoreFaviconCandidate(profile, sourceKind);
            }
        }

        return {
            dataUrl,
            sourceUrl,
            sourceKind,
            profile,
            score,
            isWhitePlate,
            reachedMin,
            minDimension,
            width: Number(dimensions.width) || 0,
            height: Number(dimensions.height) || 0
        };
    },

    async _selectBestCandidateWithConflictRule(candidates = []) {
        const validCandidates = Array.isArray(candidates)
            ? candidates.filter((candidate) => candidate && candidate.reachedMin)
            : [];
        if (validCandidates.length === 0) return null;

        let topMinDimension = 0;
        for (const candidate of validCandidates) {
            const candidateMin = Math.max(0, Number(candidate.minDimension) || 0);
            if (candidateMin > topMinDimension) topMinDimension = candidateMin;
        }

        const topCandidates = validCandidates.filter((candidate) => {
            const candidateMin = Math.max(0, Number(candidate.minDimension) || 0);
            return candidateMin === topMinDimension;
        });

        if (topCandidates.length <= 1) {
            return topCandidates[0] || validCandidates[0];
        }

        let bestTransparentCandidate = null;
        let bestNonWhiteCandidate = null;
        let bestAnyCandidate = null;

        for (const rawCandidate of topCandidates) {
            const candidate = await this._buildFaviconCandidate(
                rawCandidate.dataUrl,
                rawCandidate.sourceUrl,
                1,
                { includeVisualProfile: true }
            ) || rawCandidate;

            if (!bestAnyCandidate || candidate.score > bestAnyCandidate.score) {
                bestAnyCandidate = candidate;
            }

            if (candidate.isWhitePlate) {
                continue;
            }

            if (!bestNonWhiteCandidate || candidate.score > bestNonWhiteCandidate.score) {
                bestNonWhiteCandidate = candidate;
            }

            if (this._isTransparentPreferredProfile(candidate.profile)) {
                if (!bestTransparentCandidate || candidate.score > bestTransparentCandidate.score) {
                    bestTransparentCandidate = candidate;
                }
            }
        }

        return bestTransparentCandidate || bestNonWhiteCandidate || bestAnyCandidate || topCandidates[0] || validCandidates[0];
    },

    _normalizeNetworkBranchMode(mode = '') {
        return String(mode || '').toLowerCase() === 'domestic' ? 'domestic' : 'overseas';
    },

    _resolveNetworkLanguageBucket() {
        const normalizedCurrentLang = String((typeof currentLang === 'string' ? currentLang : (typeof window !== 'undefined' && typeof window.__bookmarkCanvasCurrentLang === 'string' ? window.__bookmarkCanvasCurrentLang : '')) || '').toLowerCase();
        if (normalizedCurrentLang.startsWith('zh')) return 'zh';
        try {
            const uiLang = String(chrome?.i18n?.getUILanguage?.() || navigator?.language || '').toLowerCase();
            return uiLang.startsWith('zh') ? 'zh' : 'non_zh';
        } catch (_) {
            return 'non_zh';
        }
    },

    _resetNetworkBranchProbeStats() {
        this.networkBranchWindow = [];
        this.networkBranchHardFailureCount = 0;
        this.networkBranchConsecutiveHardFailureCount = 0;
    },

    markNetworkBranchReevaluation(reason = '') {
        this.networkBranchLastReevaluationReason = String(reason || '');
        // no-op: branch selection is language-driven now.
    },

    requestNetworkBranchReevaluation(reason = '') {
        this.networkBranchLastReevaluationAt = Date.now();
        this.markNetworkBranchReevaluation(reason);
        return false;
    },

    _resolveNetworkBranchForFetch() {
        const languageBucket = this._resolveNetworkLanguageBucket();
        const branchMode = languageBucket === 'zh' ? 'domestic' : 'overseas';
        this.networkBranchMode = branchMode;
        return branchMode;
    },

    _isHardFailureStatus(statusCode) {
        const code = Number(statusCode);
        if (!Number.isFinite(code)) return false;
        if (code === 0 || code === 408) return true;
        return code >= 500 && code <= 599;
    },

    _isHardFailureMeta(meta) {
        if (!meta || typeof meta !== 'object') return false;
        if (meta.hardFailure === true) return true;
        if (this._isHardFailureStatus(meta.statusCode)) return true;
        const errorCode = String(meta.errorCode || '').toLowerCase();
        return errorCode === 'timeout'
            || errorCode === 'abort'
            || errorCode === 'network_error'
            || errorCode === 'fetch_failed'
            || errorCode === 'proxy_error'
            || errorCode === 'http_0';
    },

    _switchToDomesticBranch(reason = '') {
        this.networkBranchMode = 'domestic';
        this.networkBranchLocked = true;
        this.networkBranchPendingReevaluation = false;
        this.networkBranchSwitchReason = String(reason || '');
    },

    _recordBranchProbeResult({ branchMode = '', sourceUrl = '', meta = null } = {}) {
        // no-op: probe-based branch switching is disabled.
        return;
    },

    _ensureInFlightHostnameRequest(hostnameKey, url, options = {}) {
        const requestKey = this._getHostnameKey(hostnameKey);
        if (!requestKey) return Promise.resolve(fallbackIcon);

        if (this.pendingRequests.has(requestKey)) {
            return this.pendingRequests.get(requestKey);
        }

        const requestPromise = this._fetchFavicon(url, options)
            .catch(() => fallbackIcon)
            .finally(() => {
                this.pendingRequests.delete(requestKey);
            });

        this.pendingRequests.set(requestKey, requestPromise);
        return requestPromise;
    },

    // 获取favicon（带缓存和请求合并）
    async fetch(url, options = {}) {
        if (this.isInvalidUrl(url)) {
            return fallbackIcon;
        }

        try {
            const domain = this._getHostnameKey(url);
            if (!domain) {
                return fallbackIcon;
            }
            const requestedMinDimension = Math.max(0, Number(options?.minDimensionPx) || 0);
            const strictMinDimension = requestedMinDimension > 0
                ? Math.max(Math.max(1, Number(this.minFaviconDimensionPx) || 96), requestedMinDimension)
                : Math.max(1, Number(this.minFaviconDimensionPx) || 96);
            const fallbackMinCandidate = Number(options?.fallbackMinDimensionPx);
            const fallbackMinBase = Number.isFinite(fallbackMinCandidate) && fallbackMinCandidate > 0
                ? fallbackMinCandidate
                : (Number(this.minFallbackFaviconDimensionPx) || 32);
            const fallbackMinDimension = Math.max(1, Math.min(strictMinDimension, fallbackMinBase));
            const cacheMinDimension = requestedMinDimension > 0
                ? Math.max(1, Number(options?.cacheMinDimensionPx) || fallbackMinDimension)
                : 0;
            const branchMode = this._resolveNetworkBranchForFetch();
            const speedFirst = options?.speedFirst === true;
            const ignoreFailureCache = options?.ignoreFailureCache === true;

            // 同步阶段优先返回当前可用值，避免前台阻塞。
            if (!ignoreFailureCache && this._isFailureDomainActive(domain)) {
                return fallbackIcon;
            }
            if (this.memoryCache.has(domain)) {
                const memoryHit = this.memoryCache.get(domain);
                if (cacheMinDimension <= 0 || await this.isDataUrlAtLeast(memoryHit, cacheMinDimension)) {
                    return memoryHit;
                }
            }

            const requestOptions = {
                strictMinDimensionPx: strictMinDimension,
                fallbackMinDimensionPx: fallbackMinDimension,
                branchMode
            };

            if (speedFirst) {
                const networkPromise = this._ensureInFlightHostnameRequest(domain, url, requestOptions);
                const cached = await this.get(url, options);
                if (cached === 'failed') {
                    return fallbackIcon;
                }
                if (cached) {
                    if (cacheMinDimension <= 0 || await this.isDataUrlAtLeast(cached, cacheMinDimension)) {
                        return cached;
                    }
                }
                return await networkPromise;
            }

            const cached = await this.get(url, options);
            if (cached === 'failed') {
                return fallbackIcon;
            }
            if (cached) {
                if (cacheMinDimension <= 0 || await this.isDataUrlAtLeast(cached, cacheMinDimension)) {
                    return cached;
                }
            }

            return await this._ensureInFlightHostnameRequest(domain, url, requestOptions);
        } catch (e) {
            return fallbackIcon;
        }
    },

    // 实际请求favicon - 语言分支固定瀑布策略：
    // 中文分支：Cravatar -> Google S2 -> /_favicon
    // 非中文分支：Google S2 -> DuckDuckGo -> t3.gstatic.com -> /_favicon
    async _fetchFavicon(url, options = {}) {
        return new Promise(async (resolve) => {
            try {
                const domain = this._getHostnameKey(url);
                if (!domain) {
                    resolve(fallbackIcon);
                    return;
                }

                const strictMinDimension = Math.max(
                    1,
                    Number(options?.strictMinDimensionPx) || Number(this.minFaviconDimensionPx) || 96
                );
                const fallbackMinCandidate = Number(options?.fallbackMinDimensionPx);
                const fallbackMinDimension = Math.max(
                    1,
                    Math.min(
                        strictMinDimension,
                        (Number.isFinite(fallbackMinCandidate) && fallbackMinCandidate > 0)
                            ? fallbackMinCandidate
                            : (Number(this.minFallbackFaviconDimensionPx) || 32)
                    )
                );

                let activeBranchMode = this._normalizeNetworkBranchMode(options?.branchMode || this._resolveNetworkBranchForFetch());

                const strictFaviconSources = this._buildFaviconSourceList(url, domain, {
                    branchMode: activeBranchMode,
                    minDimensionPx: strictMinDimension,
                    maxDomesticGstaticSizes: 2,
                    maxOverseasGoogleSizes: 1,
                    maxDomesticCravatarSizes: 1,
                    maxBrowserSizes: 1
                });

                if (strictFaviconSources.length === 0) {
                    this.saveFailure(url);
                    resolve(fallbackIcon);
                    return;
                }

                const attemptedSourceUrls = new Set();
                const tryCandidateFromSource = async (faviconUrl, minDimensionPx, candidateBucket) => {
                    const minDimensionKey = Math.max(1, Number(minDimensionPx) || 1);
                    const attemptKey = `${faviconUrl}|${minDimensionKey}`;
                    if (!faviconUrl || attemptedSourceUrls.has(attemptKey)) {
                        return false;
                    }
                    attemptedSourceUrls.add(attemptKey);

                    const loadResult = await this._tryLoadFavicon(faviconUrl, minDimensionPx, {
                        timeoutMs: this._getSourceTimeoutMs(faviconUrl, minDimensionPx)
                    });
                    this._recordBranchProbeResult({
                        branchMode: activeBranchMode,
                        sourceUrl: faviconUrl,
                        meta: loadResult && loadResult.meta ? loadResult.meta : null
                    });
                    const result = loadResult && typeof loadResult.dataUrl === 'string' ? loadResult.dataUrl : '';
                    if (!result || result === fallbackIcon) {
                        if (activeBranchMode === 'overseas' && this.networkBranchMode === 'domestic') {
                            return 'switch_branch';
                        }
                        return false;
                    }

                    const candidate = await this._buildFaviconCandidate(result, faviconUrl, minDimensionPx);
                    if (!candidate || !candidate.reachedMin) {
                        return false;
                    }

                    if (Array.isArray(candidateBucket)) {
                        candidateBucket.push(candidate);
                    }
                    return false;
                };

                const runCandidateRound = async (sourceList, minDimensionPx, candidateBucket, options = {}) => {
                    const safeList = Array.isArray(sourceList) ? sourceList : [];
                    const parallelCount = Math.max(1, Number(options.parallelCount) || 1);
                    const stopOnFirstCandidate = options.stopOnFirstCandidate !== false;

                    for (let i = 0; i < safeList.length; i += parallelCount) {
                        const chunk = safeList.slice(i, i + parallelCount);
                        if (chunk.length === 0) break;
                        const results = await Promise.all(
                            chunk.map((sourceUrl) => tryCandidateFromSource(sourceUrl, minDimensionPx, candidateBucket))
                        );
                        if (results.includes('switch_branch')) return 'switch_branch';
                        if (stopOnFirstCandidate && candidateBucket.length > 0) return 'found';
                    }

                    return candidateBucket.length > 0 ? 'found' : 'none';
                };

                // 第一轮：默认走极速链路（>=16）；高分辨率请求会自动拉高 strictMinDimension。
                const strictCandidates = [];
                await runCandidateRound(strictFaviconSources, strictMinDimension, strictCandidates, {
                    parallelCount: 3,
                    stopOnFirstCandidate: true
                });

                activeBranchMode = this._normalizeNetworkBranchMode(this.networkBranchMode || activeBranchMode);
                let chosenCandidate = await this._selectBestCandidateWithConflictRule(strictCandidates);

                // 第二轮：放宽到兜底阈值（默认 >= 32，拒绝 16x16）
                if (!chosenCandidate && fallbackMinDimension < strictMinDimension) {
                    const fallbackFaviconSources = this._buildFaviconSourceList(url, domain, {
                        branchMode: activeBranchMode,
                        minDimensionPx: fallbackMinDimension,
                        maxDomesticGstaticSizes: 1,
                        maxOverseasGoogleSizes: 1,
                        maxDomesticCravatarSizes: 1,
                        maxBrowserSizes: 1
                    });
                    const fallbackCandidates = [];
                    await runCandidateRound(fallbackFaviconSources, fallbackMinDimension, fallbackCandidates, {
                        parallelCount: 2,
                        stopOnFirstCandidate: true
                    });
                    chosenCandidate = await this._selectBestCandidateWithConflictRule(fallbackCandidates);
                }

                // 第三轮（终极兜底）：仅在前两轮都拿不到任何可用候选时，放宽到 >=16。
                if (!chosenCandidate) {
                    const terminalFallbackMinDimension = Math.max(
                        1,
                        Math.min(
                            fallbackMinDimension,
                            Number(this.minTerminalFallbackFaviconDimensionPx) || 16
                        )
                    );
                    if (terminalFallbackMinDimension < fallbackMinDimension) {
                        const terminalFallbackSources = this._buildFaviconSourceList(url, domain, {
                            branchMode: activeBranchMode,
                            minDimensionPx: terminalFallbackMinDimension,
                            maxDomesticGstaticSizes: 1,
                            maxOverseasGoogleSizes: 1,
                            maxDomesticCravatarSizes: 1,
                            maxBrowserSizes: 1
                        });
                        const terminalCandidates = [];
                        await runCandidateRound(terminalFallbackSources, terminalFallbackMinDimension, terminalCandidates, {
                            parallelCount: 2,
                            stopOnFirstCandidate: true
                        });
                        chosenCandidate = await this._selectBestCandidateWithConflictRule(terminalCandidates);
                    }
                }

                if (chosenCandidate && chosenCandidate.dataUrl) {
                    await this.save(url, chosenCandidate.dataUrl);
                    resolve(chosenCandidate.dataUrl);
                    return;
                }

                // 所有源都失败，统一写入失败缓存（含 hard failure）
                await this.saveFailure(url);
                resolve(fallbackIcon);

            } catch (e) {
                // 静默处理错误
                resolve(fallbackIcon);
            }
        });
    },

    _pickCandidateSizes(candidates, minDimensionPx = 1, maxCount = 2) {
        const min = Math.max(1, Number(minDimensionPx) || 1);
        const limit = Math.max(1, Number(maxCount) || 1);
        const list = Array.isArray(candidates)
            ? candidates.map((size) => Number(size)).filter((size) => Number.isFinite(size) && size > 0)
            : [];
        if (list.length === 0) return [];
        const filtered = list.filter((size) => size >= min);
        const source = filtered.length > 0 ? filtered : list;
        return source.slice(0, limit);
    },

    _buildFaviconSourceList(url, domain, options = {}) {
        const branchMode = this._normalizeNetworkBranchMode(options?.branchMode || this._resolveNetworkBranchForFetch());
        const minDimensionPx = Math.max(1, Number(options?.minDimensionPx) || 1);
        const maxBrowserSizes = Math.max(1, Number(options?.maxBrowserSizes) || 1);
        const maxOverseasGoogleSizes = Math.max(1, Number(options?.maxOverseasGoogleSizes) || 1);
        const maxDomesticGstaticSizes = Math.max(1, Number(options?.maxDomesticGstaticSizes) || 2);
        const maxDomesticCravatarSizes = Math.max(1, Number(options?.maxDomesticCravatarSizes) || 1);

        const sources = [];
        const seen = new Set();
        const addSource = (sourceUrl) => {
            if (!sourceUrl || seen.has(sourceUrl)) return;
            seen.add(sourceUrl);
            sources.push(sourceUrl);
        };

        const gstaticSizes = this._pickCandidateSizes(this.publicFaviconSizeCandidates, minDimensionPx, maxDomesticGstaticSizes);
        const googleSizes = this._pickCandidateSizes(this.googleS2SizeCandidates, minDimensionPx, maxOverseasGoogleSizes);
        const cravatarSizes = this._pickCandidateSizes(this.cravatarSizeCandidates, minDimensionPx, maxDomesticCravatarSizes);
        const browserSizes = this._pickCandidateSizes(this.browserFaviconSizeCandidates, minDimensionPx, maxBrowserSizes);

        if (branchMode === 'domestic') {
            for (const size of cravatarSizes) {
                addSource(this._getCravatarFaviconUrl(domain, size));
            }
            for (const size of googleSizes) {
                addSource(this._getGoogleS2FaviconUrl(url, size));
            }
            for (const size of browserSizes) {
                addSource(this._getBrowserFaviconServiceUrl(url, size));
            }
        } else {
            for (const size of googleSizes) {
                addSource(this._getGoogleS2FaviconUrl(url, size));
            }
            addSource(`https://icons.duckduckgo.com/ip3/${domain}.ico`);
            for (const size of gstaticSizes) {
                addSource(this._getGstaticCnFaviconUrl(url, size));
            }
            for (const size of browserSizes) {
                addSource(this._getBrowserFaviconServiceUrl(url, size));
            }
        }

        return sources;
    },

    _getBrowserFaviconServiceUrl(url, size = 64) {
        try {
            const extensionApi = _getFaviconExtensionApi();
            if (!extensionApi?.runtime?.getURL) return null;
            const baseUrl = extensionApi.runtime.getURL('/_favicon/');
            return `${baseUrl}?pageUrl=${encodeURIComponent(url)}&size=${encodeURIComponent(size)}`;
        } catch (e) {
            return null;
        }
    },

    _getGstaticCnFaviconUrl(url, size = 128) {
        return `https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=${encodeURIComponent(size)}&url=${encodeURIComponent(url)}`;
    },

    _getCravatarFaviconUrl(domain, size = 64) {
        return `https://cn.cravatar.com/favicon/api/index.php?url=${encodeURIComponent(domain)}&size=${encodeURIComponent(size)}`;
    },

    _getGoogleS2FaviconUrl(url, size = 64) {
        return `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(url)}&sz=${encodeURIComponent(size)}`;
    },

    async _blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
                    resolve(reader.result);
                    return;
                }
                reject(new Error('invalid_data_url'));
            };
            reader.onerror = () => reject(reader.error || new Error('read_failed'));
            reader.readAsDataURL(blob);
        });
    },

    async _readBlobDimensions(blob) {
        return new Promise((resolve) => {
            const objectUrl = URL.createObjectURL(blob);
            const img = new Image();

            const cleanup = () => {
                try {
                    URL.revokeObjectURL(objectUrl);
                } catch (_) {
                    // ignore
                }
            };

            img.onload = () => {
                const width = img.naturalWidth || img.width || 0;
                const height = img.naturalHeight || img.height || 0;
                cleanup();
                resolve({ width, height });
            };

            img.onerror = () => {
                cleanup();
                resolve(null);
            };

            img.src = objectUrl;
        });
    },

    async _fetchImageAsDataUrl(faviconUrl, minDimensionPx = this.minFaviconDimensionPx, options = {}) {
        const timeoutMs = Math.max(500, Number(options?.timeoutMs) || Number(this.requestTimeoutMs) || 3000);
        try {
            const extensionApi = _getFaviconExtensionApi();
            if (extensionApi?.runtime?.sendMessage) {
                const requiredDimension = Math.max(1, Number(minDimensionPx) || this.minFaviconDimensionPx);
                const response = await extensionApi.runtime.sendMessage({
                    action: 'canvasFetchFaviconDataUrl',
                    url: String(faviconUrl || ''),
                    minDimensionPx: requiredDimension,
                    maxBytes: Number(this.maxFetchedBytes) || (512 * 1024),
                    timeoutMs,
                    includeMeta: true
                });

                const dataUrl = response && response.success ? response.dataUrl : '';
                const safeMeta = response && response.meta && typeof response.meta === 'object'
                    ? response.meta
                    : null;

                if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
                    return {
                        dataUrl,
                        meta: safeMeta || { attempted: true, hardFailure: false, errorCode: '' }
                    };
                }

                return {
                    dataUrl: '',
                    meta: safeMeta || {
                        attempted: true,
                        hardFailure: false,
                        errorCode: response && response.success === false ? 'proxy_error' : 'proxy_empty_result'
                    }
                };
            }
        } catch (_) {
            // 若后台代理不可用，回退到页面内 fetch 路径
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(faviconUrl, {
                signal: controller.signal
            });

            if (!response.ok) {
                const statusCode = Number(response.status) || 0;
                return {
                    dataUrl: '',
                    meta: {
                        attempted: true,
                        statusCode,
                        hardFailure: this._isHardFailureStatus(statusCode),
                        errorCode: `http_${statusCode || 0}`
                    }
                };
            }

            const contentType = (response.headers.get('content-type') || '').toLowerCase();
            if (contentType && !contentType.startsWith('image/')) {
                return {
                    dataUrl: '',
                    meta: { attempted: true, hardFailure: false, errorCode: 'non_image_content' }
                };
            }

            const declaredLength = Number(response.headers.get('content-length') || 0);
            if (Number.isFinite(declaredLength) && declaredLength > this.maxFetchedBytes) {
                return {
                    dataUrl: '',
                    meta: { attempted: true, hardFailure: false, errorCode: 'payload_too_large' }
                };
            }

            const blob = await response.blob();
            if (!blob || blob.size === 0 || blob.size > this.maxFetchedBytes) {
                return {
                    dataUrl: '',
                    meta: { attempted: true, hardFailure: false, errorCode: 'invalid_blob' }
                };
            }

            const dimensions = await this._readBlobDimensions(blob);
            const requiredDimension = Math.max(1, Number(minDimensionPx) || this.minFaviconDimensionPx);
            if (!dimensions || dimensions.width < requiredDimension || dimensions.height < requiredDimension) {
                return {
                    dataUrl: '',
                    meta: { attempted: true, hardFailure: false, errorCode: 'dimension_too_small' }
                };
            }

            const dataUrl = await this._blobToDataUrl(blob);
            return {
                dataUrl,
                meta: { attempted: true, hardFailure: false, statusCode: Number(response.status) || 200, errorCode: '' }
            };
        } catch (e) {
            const errorCode = e && e.name === 'AbortError' ? 'timeout' : 'fetch_failed';
            return {
                dataUrl: '',
                meta: {
                    attempted: true,
                    hardFailure: errorCode === 'timeout' || errorCode === 'fetch_failed',
                    errorCode
                }
            };
        } finally {
            clearTimeout(timeout);
        }
    },

    // 尝试从单个源加载 favicon，仅返回 dataURL，不在此阶段写缓存
    async _tryLoadFavicon(faviconUrl, minDimensionPx = this.minFaviconDimensionPx, options = {}) {
        try {
            const result = await this._fetchImageAsDataUrl(faviconUrl, minDimensionPx, options);
            const dataUrl = result && typeof result.dataUrl === 'string' ? result.dataUrl : '';
            if (!dataUrl || !this.isStoredFaviconData(dataUrl)) {
                return {
                    dataUrl: '',
                    meta: result && result.meta ? result.meta : { attempted: true, hardFailure: false, errorCode: 'empty_data_url' }
                };
            }
            const sourceKind = this._classifyFaviconSource(faviconUrl);
            if (sourceKind === 'cravatar' && await this._isCravatarDefaultIconDataUrl(dataUrl)) {
                return {
                    dataUrl: '',
                    meta: { attempted: true, hardFailure: false, errorCode: 'cravatar_default_icon' }
                };
            }
            return {
                dataUrl,
                meta: result && result.meta ? result.meta : { attempted: true, hardFailure: false, errorCode: '' }
            };
        } catch (e) {
            return {
                dataUrl: '',
                meta: { attempted: true, hardFailure: true, errorCode: 'fetch_failed' }
            };
        }
    }
};

const fallbackIcon = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 16 16%22%3E%3Cpath fill=%22%23999%22 d=%22M8 0l2.8 5.5 6.2 0.5-4.5 4 1.5 6-5.5-3.5-5.5 3.5 1.5-6-4.5-4 6.2-0.5z%22/%3E%3C/svg%3E';

// 安全地获取网站图标 URL（同步版本，用于兼容旧代码）
// 注意：这个函数会触发后台异步加载，初次调用返回fallbackIcon
function getFaviconUrl(url) {
    if (!url) return fallbackIcon;

    // 验证是否是有效的 HTTP/HTTPS URL
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return fallbackIcon;
    }

    // 检查是否是无效URL
    if (FaviconCache.isInvalidUrl(url)) {
        return fallbackIcon;
    }

    try {
        const domain = FaviconCache._getHostnameKey(url);
        if (!domain) return fallbackIcon;

        // 【关键修复】先检查内存缓存（在 renderTreeView 时已预热）
        if (FaviconCache.memoryCache.has(domain)) {
            return FaviconCache.memoryCache.get(domain);
        }

        // 检查失败缓存
        if (FaviconCache._isFailureDomainActive(domain)) {
            FaviconCache.fetch(url, {
                speedFirst: true,
                ignoreFailureCache: true
            }).then(dataUrl => {
                if (dataUrl && dataUrl !== fallbackIcon) {
                    updateFaviconImages(url, dataUrl);
                }
            }).catch(() => { });
            return fallbackIcon;
        }

        // 触发后台异步加载（不等待结果）
        // 注意：由于在 renderTreeView 时已经预热了缓存，
        // 这里只是作为兜底机制，处理动态添加的书签
        FaviconCache.fetch(url, { speedFirst: true }).then(dataUrl => {
            // 加载完成后，查找并更新所有使用这个URL的img标签
            if (dataUrl && dataUrl !== fallbackIcon) {
                updateFaviconImages(url, dataUrl);
            }
        });

        // 立即返回 fallback 图标作为占位符
        return fallbackIcon;
    } catch (error) {
        return fallbackIcon;
    }
}

function resolveFaviconBindingUrlFromElement(element) {
    if (!element) return '';

    const readFrom = (node) => {
        if (!node) return '';
        if (node.dataset) {
            if (node.dataset.bookmarkUrl) return node.dataset.bookmarkUrl;
            if (node.dataset.nodeUrl) return node.dataset.nodeUrl;
            if (node.dataset.url) return node.dataset.url;
        }
        if (typeof node.getAttribute === 'function') {
            return node.getAttribute('data-bookmark-url')
                || node.getAttribute('data-node-url')
                || node.getAttribute('data-url')
                || '';
        }
        return '';
    };

    let itemUrl = readFrom(element);
    if (!itemUrl && typeof element.closest === 'function') {
        const item = element.closest('[data-node-url], [data-bookmark-url], [data-url]');
        itemUrl = readFrom(item);
    }
    return typeof itemUrl === 'string' ? itemUrl.trim() : '';
}

// 更新页面上所有指定URL的favicon图片
function updateFaviconImages(url, dataUrl) {
    let updatedCount = 0;
    try {
        const domain = FaviconCache._getHostnameKey(url);
        if (!domain) return 0;

        const allImages = document.querySelectorAll(
            'img.tree-icon, img.canvas-bookmark-icon, img.search-result-favicon, img[data-bookmark-url], img[data-node-url], img[data-url]'
        );

        allImages.forEach(img => {
            const itemUrl = resolveFaviconBindingUrlFromElement(img);
            if (!itemUrl) return;

            try {
                const itemDomain = FaviconCache._getHostnameKey(itemUrl);
                if (itemDomain !== domain) return;
                if (img.src === dataUrl) return;

                img.src = dataUrl;
                if (img.style.display === 'none') {
                    img.style.display = '';
                    const prevSibling = img.previousElementSibling;
                    if (prevSibling && (prevSibling.classList.contains('search-result-icon-box-inline') || prevSibling.classList.contains('fa-globe') || prevSibling.classList.contains('fa-bookmark'))) {
                        prevSibling.style.display = 'none';
                    } else {
                        const parent = img.parentElement;
                        if (parent) {
                            const inlineFallbackIcon = parent.querySelector('.search-result-icon-box-inline, .fa-globe, .fa-bookmark');
                            if (inlineFallbackIcon) {
                                inlineFallbackIcon.style.display = 'none';
                            }
                        }
                    }
                }

                updatedCount++;
            } catch (_) {
                // 忽略无效URL
            }
        });
    } catch (_) {
        // 静默处理
    }
    return updatedCount;
}

// 异步获取favicon（推荐使用，支持完整缓存）
async function getFaviconUrlAsync(url) {
    if (!url) return fallbackIcon;

    if (!url.startsWith('http://') && !url.startsWith('https://')) {
        return fallbackIcon;
    }

    return await FaviconCache.fetch(url);
}

// 预加载单个图标（使用新的缓存系统）
async function preloadIcon(url) {
    try {
        // 基本验证
        if (!url || FaviconCache.isInvalidUrl(url)) {
            return;
        }

        // 使用缓存系统获取favicon（会自动缓存）
        await FaviconCache.fetch(url);
    } catch (error) {
        console.warn('[图标预加载] URL 预加载失败:', url, error.message);
    }
}

// 【关键修复】预热 favicon 内存缓存（从 IndexedDB 批量加载）
// 用于解决切换视图时图标变成五角星的问题
async function warmupFaviconCache(bookmarkUrls) {
    if (!bookmarkUrls || bookmarkUrls.length === 0) return;

    try {
        ;

        // 初始化 IndexedDB（如果还没初始化）
        if (!FaviconCache.db) {
            await FaviconCache.init();
        }

        // 批量从 IndexedDB 读取所有域名的 favicon
        const domains = new Set();
        bookmarkUrls.forEach(url => {
            try {
                if (!FaviconCache.isInvalidUrl(url)) {
                    const domain = FaviconCache._getHostnameKey(url);
                    if (!domain) return;
                    domains.add(domain);
                }
            } catch (e) {
                // 忽略无效URL
            }
        });

        if (domains.size === 0) return;

        ;

        const missingDomains = [];
        for (const domain of domains) {
            if (!FaviconCache.memoryCache.has(domain)) {
                missingDomains.push(domain);
            }
        }
        if (missingDomains.length === 0) return;

        // 批量并行读取（同一事务内派发所有 get，避免跨微任务事务失活且大幅提速）
        const transaction = FaviconCache.db.transaction([FaviconCache.storeName], 'readonly');
        const store = transaction.objectStore(FaviconCache.storeName);

        await Promise.all(missingDomains.map((domain) => new Promise((resolve) => {
            try {
                const request = store.get(domain);
                request.onsuccess = () => {
                    if (request.result && FaviconCache.isStoredFaviconData(request.result.dataUrl)) {
                        FaviconCache.memoryCache.set(domain, request.result.dataUrl);
                    }
                    resolve();
                };
                request.onerror = () => resolve();
            } catch (_) {
                resolve();
            }
        })));

        ;
    } catch (error) {
        console.warn('[Favicon预热] 失败:', error);
    }
}

async function handleIncomingTabFaviconUpdate(url, incomingDataUrl) {
    if (!url || !incomingDataUrl || !FaviconCache.isStoredFaviconData(incomingDataUrl)) return false;
    try {
        const existing = await FaviconCache.get(url);
        const canBackfillHole = !existing || existing === 'failed' || existing === fallbackIcon;
        if (!canBackfillHole) {
            const getDataUrlArea = async (dataUrl) => {
                const dims = await FaviconCache.getDataUrlDimensions(dataUrl);
                return dims ? (Number(dims.width) * Number(dims.height)) : 0;
            };
            const [existingArea, incomingArea] = await Promise.all([
                getDataUrlArea(existing),
                getDataUrlArea(incomingDataUrl)
            ]);
            if (incomingArea > 0 && existingArea > 0 && incomingArea < existingArea) {
                return false;
            }
        }
        await FaviconCache.save(url, incomingDataUrl);
        updateFaviconImages(url, incomingDataUrl);
        return true;
    } catch (_) {
        return false;
    }
}
