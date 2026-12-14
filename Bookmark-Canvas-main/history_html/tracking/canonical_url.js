/* Shared verbatim normalization for visit and time ledgers. */
(function(root) {
    function parseCanonicalUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return null;
        const trimmed = rawUrl.trim();
        if (!trimmed) return null;

        try {
            const u = new URL(trimmed);
            u.hash = '';

            const hostnameLower = (u.hostname || '').toLowerCase();
            const hostLower = (u.host || hostnameLower).toLowerCase();
            const cleanHost = hostLower.startsWith('www.') ? hostLower.slice(4) : hostLower;
            const domain = hostnameLower.startsWith('www.') ? hostnameLower.slice(4) : hostnameLower;

            if (u.search && (u.search.includes('utm_') || u.search.includes('spm') || u.search.includes('fbclid') ||
                u.search.includes('gclid') || u.search.includes('_ga') || u.search.includes('from=') || u.search.includes('ref=') || u.search.includes('feature='))) {
                const isCodeRepoHost = cleanHost === 'github.com' || cleanHost.endsWith('.github.com') || cleanHost === 'gitlab.com' || cleanHost.endsWith('.gitlab.com');
                const trackingParams = [
                    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
                    'spm', 'from', 'feature', 'fbclid', 'gclid', '_ga'
                ];
                if (!isCodeRepoHost) {
                    trackingParams.push('ref');
                }
                for (let i = 0; i < trackingParams.length; i++) {
                    u.searchParams.delete(trackingParams[i]);
                }
            }

            let path = u.pathname;
            if (path.length > 1 && path.endsWith('/')) {
                path = path.slice(0, -1);
            } else if (path === '/') {
                path = '';
            }
            const query = u.search ? u.search : '';

            let canonicalUrl = '';
            if (u.protocol === 'http:' || u.protocol === 'https:') {
                canonicalUrl = cleanHost + path + query;
            } else if (u.protocol === 'file:') {
                canonicalUrl = 'file://' + path + query;
            } else {
                canonicalUrl = (u.protocol ? u.protocol.toLowerCase() + '//' : '') + cleanHost + path + query;
            }

            return { canonicalUrl, domain };
        } catch (_) {
            let clean = trimmed.replace(/#.*$/, '');
            if (clean.length > 8 && clean.endsWith('/')) {
                clean = clean.slice(0, -1);
            }
            const canonicalUrl = clean.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
            let domain = '';
            try {
                domain = canonicalUrl.split('/')[0].split('?')[0].split(':')[0].toLowerCase();
            } catch (_) {}
            return { canonicalUrl, domain };
        }
    }

    // Title matching is scoped to an HTTP(S) host, including its port.
    function titleKey(rawUrl, title) {
        if (typeof title !== 'string' || !title.trim()) return '';
        try {
            const url = new URL(rawUrl);
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
            const trimmed = title.trim();
            if (isGenericPlaceholderTitle(trimmed, url)) return '';
            return JSON.stringify([url.host.toLowerCase(), trimmed]);
        } catch (_) {
            return '';
        }
    }

    const GENERIC_TITLE_KEYS = new Set([
        'search', 'search results', '搜索', '搜索结果', 'home', '首页', '主页',
        'login', 'sign in', '登录', 'untitled', 'new tab', 'loading', 'index'
    ]);

    function isGenericPlaceholderTitle(trimmed, url) {
        const lower = trimmed.toLowerCase();
        const hostname = (url.hostname || '').toLowerCase();
        const bareHost = hostname.startsWith('www.') ? hostname.slice(4) : hostname;
        if (hostname && lower === hostname) return true;
        if (bareHost && lower === bareHost) return true;
        return GENERIC_TITLE_KEYS.has(lower);
    }

    const SEARCH_QUERY_PARAMS = ['q', 'query', 'keyword', 'keywords', 'wd', 'word', 'search', 'search_query'];

    function readSearchQueryValues(url) {
        const values = new Map();
        if (!url) return values;
        for (const key of SEARCH_QUERY_PARAMS) {
            const list = url.searchParams.getAll(key)
                .filter(userValue => typeof userValue === 'string' && userValue.trim() !== '')
                .sort();
            if (list.length) values.set(key, list);
        }
        return values;
    }

    function hasConflictingSearchQuery(rawUrl, candidateCanonical) {
        try {
            const visitUrl = new URL(rawUrl);
            const candidateSource = /^[a-z][a-z0-9+.-]*:\/\//i.test(candidateCanonical)
                ? candidateCanonical
                : `https://${candidateCanonical}`;
            const bookmarkUrl = new URL(candidateSource);
            const visitValues = readSearchQueryValues(visitUrl);
            const bookmarkValues = readSearchQueryValues(bookmarkUrl);
            const keys = new Set([...visitValues.keys(), ...bookmarkValues.keys()]);
            for (const key of keys) {
                const left = visitValues.get(key);
                const right = bookmarkValues.get(key);
                if (!left && !right) continue;
                if (!left || !right) return true;
                if (left.length !== right.length || left.some((value, index) => value !== right[index])) return true;
            }
            return false;
        } catch (_) {
            return false;
        }
    }

    function addTitleKey(index, key, canonicalUrl) {
        if (!key) return;
        // Duplicate copies of one URL remain unique; different URLs are ambiguous.
        if (!index.has(key)) index.set(key, canonicalUrl);
        else if (index.get(key) !== canonicalUrl) index.set(key, '');
    }

    function addTitleCandidate(index, rawUrl, title, canonicalUrl) {
        addTitleKey(index, titleKey(rawUrl, title), canonicalUrl);
    }

    function matchBookmarkUrl(rawUrl, title, targets, titleIndex, parsed = parseCanonicalUrl(rawUrl)) {
        const canonicalUrl = parsed?.canonicalUrl || '';
        if (targets.has(canonicalUrl)) return canonicalUrl;
        if (!titleIndex?.size) return '';
        const candidate = titleIndex?.get(titleKey(rawUrl, title)) || '';
        if (!candidate) return '';
        if (hasConflictingSearchQuery(rawUrl, candidate)) return '';
        return candidate;
    }

root.BookmarkCanonicalUrl = { parseCanonicalUrl, titleKey, addTitleKey, addTitleCandidate, matchBookmarkUrl };
})(globalThis);
