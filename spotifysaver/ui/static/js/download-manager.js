class DownloadManager {
    constructor(apiClient, uiManager, saveStateCallback = null) {
        this.apiClient = apiClient;
        this.uiManager = uiManager;
        this.saveStateCallback = saveStateCallback;
        // The queue lives on the server; this array only mirrors it for
        // rendering, so downloads survive the page being closed.
        this.queue = [];
        this.localIdCounter = 0;
        this.queuePaused = false;
        this.pollTimer = null;
        this.pollInterval = 5000;
        this.mode = 'audio';
        this.approvingAllTaskIds = new Set();
    }

    getFormData() {
        if (this.mode === 'video') {
            return {
                spotify_url: document.getElementById('spotify-url').value,
                media_type: 'video',
                output_dir: document.getElementById('video-output-dir').value,
                video_format: document.getElementById('video-format').value,
                video_resolution: parseInt(document.getElementById('video-resolution').value),
                include_subtitles: document.getElementById('include-subtitles').checked,
                overwrite_existing: document.getElementById('video-overwrite-existing').checked
            };
        }

        const bitrateValue = document.getElementById('bitrate').value;
        const bitrate = bitrateValue === 'best' ? 256 : parseInt(bitrateValue);
        
        return {
            spotify_url: document.getElementById('spotify-url').value,
            media_type: 'audio',
            output_dir: document.getElementById('output-dir').value,
            output_format: document.getElementById('format').value,
            bit_rate: bitrate,
            download_lyrics: document.getElementById('include-lyrics').checked,
            download_cover: true, // Always download cover
            generate_nfo: document.getElementById('create-nfo').checked,
            trim_silence: document.getElementById('trim-silence').checked,
            overwrite_existing: document.getElementById('overwrite-existing').checked
        };
    }

    validateForm() {
        const formData = this.getFormData();
        
        if (!formData.spotify_url) {
            this.uiManager.updateStatus('Please enter a valid Spotify URL', 'error');
            return false;
        }

        if (!formData.output_dir) {
            this.uiManager.updateStatus('Choose a download folder', 'error');
            return false;
        }
        
        if (formData.media_type === 'video') {
            if (!this.isYouTubeCollectionUrl(formData.spotify_url) &&
                !this.isYouTubeTrackUrl(formData.spotify_url)) {
                this.uiManager.updateStatus(
                    'Video downloads need a YouTube video or playlist link.',
                    'error'
                );
                return false;
            }
            return true;
        }

        if (!formData.spotify_url.includes('spotify.com') &&
            !this.isYouTubeCollectionUrl(formData.spotify_url) &&
            !this.isYouTubeTrackUrl(formData.spotify_url) &&
            !this.isSoundCloudTrackUrl(formData.spotify_url)) {
            this.uiManager.updateStatus(
                'Enter a Spotify link, a YouTube track or playlist link, or a SoundCloud track link.',
                'error'
            );
            return false;
        }
        
        return true;
    }

    isYouTubeCollectionUrl(url) {
        try {
            const parsedUrl = new URL(url);
            const hosts = new Set([
                'music.youtube.com',
                'youtube.com',
                'www.youtube.com',
                'm.youtube.com'
            ]);
            const path = parsedUrl.pathname.replace(/\/$/, '');
            const playlistId = parsedUrl.searchParams.get('list') || '';
            const isRadio = path === '/watch' && playlistId.toUpperCase().startsWith('RD');
            return hosts.has(parsedUrl.hostname.toLowerCase()) &&
                ['/playlist', '/watch'].includes(path) &&
                Boolean(playlistId) &&
                !isRadio &&
                !(path === '/watch' && parsedUrl.searchParams.has('v'));
        } catch (_error) {
            return false;
        }
    }

    isSoundCloudTrackUrl(url) {
        try {
            const parsedUrl = new URL(url);
            if (!['http:', 'https:'].includes(parsedUrl.protocol) ||
                parsedUrl.username ||
                parsedUrl.password ||
                !['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']
                .includes(parsedUrl.hostname.toLowerCase())) {
                return false;
            }
            const pathParts = parsedUrl.pathname.split('/').filter(Boolean);
            if (pathParts.length === 3 && pathParts[2].startsWith('s-')) {
                pathParts.pop();
            }
            const reservedPaths = new Set([
                'albums', 'comments', 'discover', 'likes', 'playlists',
                'reposts', 'sets', 'spotlight', 'stations', 'tracks'
            ]);
            return pathParts.length === 2 &&
                !reservedPaths.has(pathParts[0].toLowerCase()) &&
                !reservedPaths.has(pathParts[1].toLowerCase());
        } catch (_error) {
            return false;
        }
    }

    isYouTubeTrackUrl(url) {
        try {
            const parsedUrl = new URL(url);
            const hosts = new Set([
                'music.youtube.com',
                'youtube.com',
                'www.youtube.com',
                'm.youtube.com',
                'youtu.be'
            ]);
            if (!hosts.has(parsedUrl.hostname.toLowerCase())) {
                return false;
            }
            if (parsedUrl.hostname.toLowerCase() === 'youtu.be') {
                return Boolean(parsedUrl.pathname.replace(/^\//, ''));
            }
            if (parsedUrl.pathname.replace(/\/$/, '') === '/watch') {
                return Boolean(parsedUrl.searchParams.get('v'));
            }
            return /^\/(shorts|embed)\/[^/]+/.test(parsedUrl.pathname);
        } catch (_error) {
            return false;
        }
    }

    getQueueKey(url) {
        try {
            const parsedUrl = new URL(url);
            const hostname = parsedUrl.hostname.toLowerCase().replace(/^www\./, '');
            const spotifyMatch = parsedUrl.pathname.match(/\/(album|playlist|track)\/([^/]+)/i);
            if (hostname.endsWith('spotify.com') && spotifyMatch) {
                return `spotify:${spotifyMatch[1].toLowerCase()}:${spotifyMatch[2]}`;
            }

            const videoId = parsedUrl.searchParams.get('v') ||
                (hostname === 'youtu.be' ? parsedUrl.pathname.replace(/^\//, '') : null);
            if (videoId) {
                return `youtube:track:${videoId}`;
            }

            const playlistId = parsedUrl.searchParams.get('list');
            if (playlistId) {
                return `youtube:playlist:${playlistId}`;
            }

            for (const parameter of Array.from(parsedUrl.searchParams.keys())) {
                if (parameter === 'si' || parameter === 'feature' || parameter.startsWith('utm_')) {
                    parsedUrl.searchParams.delete(parameter);
                }
            }
            parsedUrl.searchParams.sort();
            return `${hostname}${parsedUrl.pathname.replace(/\/$/, '')}?${parsedUrl.searchParams}`;
        } catch (_error) {
            return url.trim();
        }
    }

    getQueueTitle(url) {
        try {
            const parsedUrl = new URL(url);
            const spotifyMatch = parsedUrl.pathname.match(/\/(album|playlist|track)\/([^/]+)/i);
            if (spotifyMatch) {
                return `${spotifyMatch[1][0].toUpperCase()}${spotifyMatch[1].slice(1)} ${spotifyMatch[2]}`;
            }
            if (this.isSoundCloudTrackUrl(url)) {
                const title = parsedUrl.pathname.split('/').filter(Boolean)[1]
                    .replace(/[-_]+/g, ' ');
                return `SoundCloud: ${title}`;
            }
            const videoId = parsedUrl.searchParams.get('v');
            if (videoId) {
                return `YouTube track ${videoId}`;
            }
            const playlistId = parsedUrl.searchParams.get('list');
            if (playlistId) {
                return `YouTube collection ${playlistId}`;
            }
            return `YouTube track ${parsedUrl.pathname.replace(/^\//, '')}`;
        } catch (_error) {
            return url;
        }
    }

    loadQueueItemDetails(queueItem) {
        if (
            this.isYouTubeCollectionUrl(queueItem.url) ||
            this.isYouTubeTrackUrl(queueItem.url) ||
            this.isSoundCloudTrackUrl(queueItem.url)
        ) {
            return;
        }

        queueItem.inspectPromise = this.apiClient.inspectSpotifyUrl(queueItem.url);
        queueItem.inspectPromise.then((data) => {
            queueItem.trackData = data;
            if (data.name) queueItem.title = data.name;
            this.uiManager.renderDownloadQueue(this.queue);
        }, (error) => {
            queueItem.inspectionError = error.message;
            this.uiManager.renderDownloadQueue(this.queue);
        });
    }

    // The server owns the queue: adding an item just hands it a download
    // request, and the server keeps running it even if this page is closed.
    async startDownload() {
        if (!this.validateForm()) {
            return false;
        }

        const formData = this.getFormData();
        const queueKey = this.getQueueKey(formData.spotify_url) +
            (formData.media_type === 'video' ? ':video' : '');
        const duplicate = this.queue.find((item) => item.key === queueKey &&
            ['queued', 'downloading', 'paused', 'awaiting_confirmation'].includes(item.status));
        if (duplicate) {
            this.uiManager.updateStatus(`${duplicate.title} is already in the queue.`, 'info');
            return false;
        }

        const queueItem = {
            id: `local-${++this.localIdCounter}`,
            key: queueKey,
            url: formData.spotify_url,
            isYouTubeCollection: this.isYouTubeCollectionUrl(formData.spotify_url),
            title: this.getQueueTitle(formData.spotify_url),
            resolvedTitle: null,
            formData,
            status: 'queued',
            progress: 0,
            trackData: null,
            trackStates: new Map(),
            trackUpdateCursor: 0,
            lastLoggedTrack: null,
            lastLoggedTrackState: null,
            loggedTerminal: false
        };
        this.queue.push(queueItem);
        this.uiManager.renderDownloadQueue(this.queue);
        this.uiManager.addLogEntry(`${queueItem.title} added to queue`, 'info');
        this.loadQueueItemDetails(queueItem);
        this.ensurePolling();
        return this.submitToServer(queueItem);
    }

    async submitToServer(queueItem) {
        try {
            const result = await this.apiClient.startDownload(queueItem.formData);
            queueItem.id = result.task_id;
            queueItem.status = 'queued';
            queueItem.submissionRejected = false;
            this.uiManager.addLogEntry(`Download queued with ID: ${result.task_id}`, 'success');
            this.uiManager.renderDownloadQueue(this.queue);
            return true;
        } catch (error) {
            queueItem.status = 'failed';
            queueItem.error_message = error.message;
            queueItem.submissionRejected = error.status >= 400 && error.status < 500;
            this.uiManager.updateStatus(`Error: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Error: ${error.message}`, 'error');
            this.uiManager.renderDownloadQueue(this.queue);
            return false;
        }
    }

    ensurePolling() {
        if (this.pollTimer) return;
        this.pollOnce();
        this.pollTimer = setInterval(() => this.pollOnce(), this.pollInterval);
    }

    async pollOnce() {
        try {
            const data = await this.apiClient.getQueue();
            this.queuePaused = Boolean(data.paused);
            this.reconcileQueue(data.tasks || []);
        } catch (error) {
            console.warn('Error refreshing download queue:', error);
        }
    }

    mapServerStatus(task) {
        switch (task.status) {
            case 'processing':
            case 'cancelling':
                return 'downloading';
            case 'queued':
                return this.queuePaused && task.error_message === 'Paused by user' ? 'paused' : 'queued';
            case 'awaiting_confirmation':
                return 'awaiting_confirmation';
            case 'cancelled':
                return 'cancelled';
            default:
                return task.status; // completed, failed
        }
    }

    // Rebuilds the local queue from the server's queue snapshot, keeping any
    // client-only fields (track metadata, log dedupe state) tied to each id.
    reconcileQueue(serverTasks) {
        const existingById = new Map(this.queue.map((item) => [item.id, item]));
        const localOnly = this.queue.filter((item) => String(item.id).startsWith('local-'));

        const merged = serverTasks.map((task) => {
            const existing = existingById.get(task.task_id);
            const item = existing || {
                id: task.task_id,
                key: this.getQueueKey(task.spotify_url || '') +
                    (task.media_type === 'video' ? ':video' : ''),
                url: task.spotify_url || '',
                isYouTubeCollection: this.isYouTubeCollectionUrl(task.spotify_url || ''),
                title: this.getQueueTitle(task.spotify_url || ''),
                resolvedTitle: task.title || null,
                formData: {
                    spotify_url: task.spotify_url,
                    output_dir: task.output_dir,
                    media_type: task.media_type,
                    output_format: task.output_format,
                    bit_rate: task.bit_rate,
                    content_type: task.content_type
                },
                trackData: null,
                trackStates: new Map(),
                trackUpdateCursor: 0,
                lastLoggedTrack: null,
                lastLoggedTrackState: null,
                loggedTerminal: false
            };
            this.applyTaskToItem(item, task);
            return item;
        });

        // Keep unacknowledged items, including rejected submissions, visible locally.
        this.queue = merged.concat(localOnly.filter(
            (item) => !item.error_message || item.submissionRejected
        ));
        this.uiManager.renderDownloadQueue(this.queue);
        this.updateGlobalStatus();
    }

    applyTaskToItem(item, task) {
        item.progress = task.progress || 0;
        item.error_message = task.error_message;
        item.failed_track_names = task.failed_track_names || [];
        item.warning_message = task.warning_message;
        item.storage_blocked = task.storage_blocked === true;
        item.output_directory = task.output_directory;
        item.download_url = task.download_url;
        item.queue_position = task.queue_position;
        item.confirmation_required = task.confirmation_required === true;
        item.confirmation_title = task.confirmation_title || null;
        item.confirmation_url = task.confirmation_url || null;
        item.confirmation_track_number = task.confirmation_track_number || null;
        item.confirmation_source = task.confirmation_source || null;
        item.currentTrackStatus = task.current_track_status || null;
        item.completedTracks = task.completed_tracks || 0;
        item.failedTracks = task.failed_tracks || 0;
        item.totalTracks = task.total_tracks || 0;
        item.playlistVerification = task.playlist_verification;
        item.formData = { ...item.formData, content_type: task.content_type };
        if (task.spotify_url) item.url = task.spotify_url;
        item.isYouTubeCollection = this.isYouTubeCollectionUrl(item.url);
        if (task.title) item.resolvedTitle = task.title;
        // Prefer the server-resolved display name (e.g. real album title)
        // over the URL-derived placeholder used before it's known.
        if (task.title) item.title = task.title;
        // The server resolves the full track listing once, so every client
        // (not just the one that started the download) can render it.
        if (
            Array.isArray(task.tracks) &&
            (
                task.tracks.length ||
                ['completed', 'failed', 'cancelled'].includes(task.status) ||
                task.error_message === 'Remaining tracks cleared by user'
            )
        ) {
            item.trackData = { tracks: task.tracks };
        }
        item.status = this.mapServerStatus(task);

        // Consume every result event so fast failures cannot be overwritten
        // by the next track before the browser polls again.
        const trackUpdates = task.track_updates || [];
        trackUpdates.slice(item.trackUpdateCursor).forEach((update) => {
            const resultState = update.status === 'downloading'
                ? 'downloading'
                : update.status === 'awaiting_confirmation'
                    ? 'waiting'
                : update.status === 'error'
                ? 'error'
                : update.status === 'completed'
                    ? 'completed'
                    : null;
            if (resultState && update.track_number) {
                this.updateTrackState(item, update.track_number, resultState);
                if (resultState === 'error' && update.track_name) {
                    this.uiManager.addLogEntry(`Failed: ${update.track_name}`, 'error');
                }
            }
        });
        item.trackUpdateCursor = trackUpdates.length;

        if (
            item.warning_message &&
            item.lastLoggedWarningMessage !== item.warning_message
        ) {
            this.uiManager.addLogEntry(item.warning_message, 'error');
            item.lastLoggedWarningMessage = item.warning_message;
        }

        if (task.status === 'processing' && task.current_track_number) {
            if (task.current_track_status !== 'error' && task.current_track_status !== 'completed') {
                this.updateTrackState(item, task.current_track_number, 'downloading');
            }
        }

        this.logTrackStatus(item, task);
        this.logTerminalStateOnce(item, task);
    }

    logTrackStatus(item, task) {
        if (item.lastLoggedTrack && item.lastLoggedTrackState) {
            const lastTrackNumber = this.findTrackNumberByName(item, item.lastLoggedTrack);
            if (lastTrackNumber) {
                const currentState = item.trackStates.get(lastTrackNumber);
                if (currentState !== item.lastLoggedTrackState &&
                    (currentState === 'completed' || currentState === 'error')) {
                    const message = currentState === 'completed' ? 'Completed' : 'Failed';
                    this.uiManager.addLogEntry(`${message}: ${item.lastLoggedTrack}`,
                        currentState === 'completed' ? 'success' : 'error');
                    item.lastLoggedTrackState = currentState;
                }
            }
        }

        if (task.current_track && task.current_track !== item.lastLoggedTrack) {
            this.uiManager.addLogEntry(`Downloading: ${task.current_track}`, 'info');
            item.lastLoggedTrack = task.current_track;
            const trackNumber = this.findTrackNumberByName(item, task.current_track);
            item.lastLoggedTrackState = trackNumber ? (item.trackStates.get(trackNumber) || 'downloading') : 'downloading';
        }
    }

    logTerminalStateOnce(item, task) {
        if (item.loggedTerminal) return;
        if (!['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(task.status)) return;
        item.loggedTerminal = true;

        if (['completed', 'completed_with_errors'].includes(task.status)) {
            const summary = task.total_tracks
                ? `Downloaded ${task.completed_tracks}/${task.total_tracks} tracks`
                : 'Download completed successfully';
            const hasFailures = task.status === 'completed_with_errors' ||
                (task.failed_track_names || []).length > 0;
            this.uiManager.addLogEntry(summary, hasFailures ? 'error' : 'success');
            if (item.trackData && item.trackData.tracks) {
                item.trackData.tracks.forEach((track, index) => {
                    const trackKey = track.number || index + 1;
                    const state = (task.failed_track_names || []).includes(track.name) ? 'error' : 'completed';
                    this.updateTrackState(item, trackKey, state);
                });
            } else {
                item.trackStates.forEach((state, trackNumber) => {
                    if (state !== 'error') this.updateTrackState(item, trackNumber, 'completed');
                });
            }
        } else if (task.status === 'failed') {
            this.uiManager.addLogEntry(`Error: ${task.error_message || 'Download failed'}`, 'error');
        } else if (task.status === 'cancelled') {
            this.uiManager.addLogEntry(`${item.title}: download cancelled`, 'info');
        }
    }

    updateGlobalStatus() {
        const active = this.queue.find((item) => item.status === 'downloading');
        const hasQueuedWork = this.queue.some((item) =>
            ['queued', 'paused', 'awaiting_confirmation'].includes(item.status)
        );
        const hasWork = Boolean(active) || hasQueuedWork;

        // The "downloading" flag only stays true while something is actually
        // running (or in the middle of being stopped); once the pause is
        // fully applied it drops so the button flips to "Resume Download".
        const downloadingFlag = this.queuePaused ? Boolean(active) : hasWork;
        this.uiManager.updateUI(downloadingFlag, this.queuePaused);

        if (active) {
            const checkingPlaylistEntries = active.playlistVerification;
            const playlistTitle = active.resolvedTitle;
            const approvalCount = active.trackData?.tracks?.filter(
                (track) => track.confirmation_required
            ).length || 0;
            const activeTrackCount = [...active.trackStates.values()]
                .filter((state) => state === 'downloading').length;
            const awaitingTrackApproval = approvalCount > 0 && activeTrackCount === 0;
            const finishedTracks = active.completedTracks + active.failedTracks;
            const displayedProgress = awaitingTrackApproval && active.totalTracks
                ? (finishedTracks / active.totalTracks) * 100
                : active.progress || 0;
            this.uiManager.updateProgress(displayedProgress);
            this.uiManager.updateStatus(
                awaitingTrackApproval
                    ? `Downloaded ${active.completedTracks}/${active.totalTracks}. ${approvalCount} track${approvalCount === 1 ? '' : 's'} awaiting approval.`
                    : checkingPlaylistEntries
                    ? `${checkingPlaylistEntries === 'rechecking' ? 'Re-verifying' : 'Checking'} YouTube playlist entries${playlistTitle ? ` for ${playlistTitle}` : ''}...`
                    : activeTrackCount > 1
                    ? `Downloading ${activeTrackCount} tracks from ${active.title}... ${Math.round(active.progress || 0)}%`
                    : `Downloading ${active.title}... ${Math.round(active.progress || 0)}%`,
                'info'
            );
        } else if (this.queuePaused && hasWork) {
            this.uiManager.updateStatus('Queue paused. Resume to continue.', 'info');
        } else if (this.queue.some((item) => item.status === 'awaiting_confirmation')) {
            const awaiting = this.queue.find((item) => item.status === 'awaiting_confirmation');
            this.uiManager.updateStatus(
                `Awaiting your approval: ${awaiting.confirmation_title || awaiting.title}`,
                'info'
            );
        } else if (hasWork) {
            this.uiManager.updateStatus('Waiting for a free download slot...', 'info');
        } else if (!this.queue.length) {
            this.uiManager.updateProgress(0);
        } else {
            // Replace a stale active-work message once everything has finished.
            const statusEl = document.getElementById('status-message');
            const activeMessagePrefixes = [
                'Downloading ',
                'Checking YouTube playlist entries',
                'Re-verifying YouTube playlist entries'
            ];
            if (
                statusEl &&
                activeMessagePrefixes.some((prefix) => statusEl.textContent.startsWith(prefix))
            ) {
                const last = this.queue[this.queue.length - 1];
                if (last.status === 'completed') {
                    this.uiManager.updateProgress(100);
                    this.uiManager.updateStatus(`Completed ${last.title}`, 'success');
                } else if (last.status === 'completed_with_errors') {
                    this.uiManager.updateProgress(100);
                    this.uiManager.updateStatus(`Completed ${last.title} with errors`, 'error');
                } else if (last.status === 'failed') {
                    this.uiManager.updateStatus(`Failed ${last.title}`, 'error');
                } else {
                    this.uiManager.updateStatus('Download stopped.', 'info');
                }
            }
        }

        if (this.saveStateCallback) this.saveStateCallback();
    }

    async stopDownload() {
        if (this.queuePaused) {
            await this.resumeDownload();
            return;
        }
        try {
            await this.apiClient.pauseQueue();
            this.queuePaused = true;
            this.uiManager.updateStatus('Pausing queue...', 'info');
            await this.pollOnce();
            this.ensurePolling();
        } catch (error) {
            this.uiManager.updateStatus(`Could not pause queue: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Could not pause queue: ${error.message}`, 'error');
        }
    }

    async resumeDownload() {
        try {
            await this.apiClient.resumeQueue();
            this.queuePaused = false;
            this.uiManager.updateStatus('Resuming download queue...', 'info');
            await this.pollOnce();
            this.ensurePolling();
        } catch (error) {
            this.uiManager.updateStatus(`Could not resume queue: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Could not resume queue: ${error.message}`, 'error');
        }
    }

    async clearQueue() {
        try {
            await this.apiClient.clearQueuedDownloads();
            this.uiManager.updateStatus('Queued downloads cleared.', 'info');
            await this.pollOnce();
        } catch (error) {
            this.uiManager.updateStatus(`Could not clear queue: ${error.message}`, 'error');
        }
    }

    async clearCompleted() {
        try {
            const result = await this.apiClient.clearCompletedDownloads();
            const rejectedCount = this.queue.filter((item) => item.submissionRejected).length;
            this.queue = this.queue.filter((item) => !item.submissionRejected);
            const removedCount = result.removed + rejectedCount;
            this.uiManager.updateStatus(
                removedCount
                    ? `Removed ${removedCount} finished or rejected download entr${removedCount === 1 ? 'y' : 'ies'}.`
                    : 'No completed downloads to clear.',
                'info'
            );
            this.uiManager.renderDownloadQueue(this.queue);
            await this.pollOnce();
        } catch (error) {
            this.uiManager.updateStatus(`Could not clear completed downloads: ${error.message}`, 'error');
        }
    }

    async removeItem(taskId) {
        try {
            await this.apiClient.removeDownload(taskId);
            await this.pollOnce();
        } catch (error) {
            this.uiManager.updateStatus(`Could not remove download: ${error.message}`, 'error');
        }
    }

    async retryItem(taskId) {
        const item = this.queue.find((queueItem) => queueItem.id === taskId);
        if (!item || !['failed', 'completed_with_errors'].includes(item.status)) return;

        try {
            if (String(taskId).startsWith('local-')) {
                item.status = 'queued';
                item.error_message = null;
                item.submissionRejected = false;
                this.uiManager.renderDownloadQueue(this.queue);
                await this.submitToServer(item);
                if (item.status === 'failed') {
                    throw new Error(item.error_message || 'Could not retry download');
                }

            } else {
                await this.apiClient.retryDownload(taskId);
                await this.pollOnce();
            }
            this.uiManager.updateStatus('Download retry queued', 'success');
            this.ensurePolling();
        } catch (error) {
            this.uiManager.updateStatus(`Could not retry download: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Could not retry download: ${error.message}`, 'error');
        }
    }

    async confirmYouTubeItem(taskId, trackNumber = null) {
        try {
            await this.apiClient.confirmYouTubeDownload(taskId, trackNumber);
            await this.pollOnce();
            this.ensurePolling();
        } catch (error) {
            this.uiManager.updateStatus(`Could not approve YouTube download: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Could not approve YouTube download: ${error.message}`, 'error');
        }
    }

    async approveAllYouTubeItems(taskId) {
        const item = this.queue.find((queueItem) => queueItem.id === taskId);
        if (!item || this.approvingAllTaskIds.has(taskId)) return;

        this.approvingAllTaskIds.add(taskId);
        item.approvingAll = true;
        this.uiManager.renderDownloadQueue(this.queue);
        try {
            await this.apiClient.confirmAllYouTubeDownloads(taskId);
            await this.pollOnce();
            this.ensurePolling();
        } catch (error) {
            this.uiManager.updateStatus(`Could not approve YouTube downloads: ${error.message}`, 'error');
            this.uiManager.addLogEntry(`Could not approve YouTube downloads: ${error.message}`, 'error');
        } finally {
            this.approvingAllTaskIds.delete(taskId);
            item.approvingAll = false;
            this.uiManager.renderDownloadQueue(this.queue);
        }
    }

    // Removes a single queue item, whether it's still queued, actively
    // downloading (stopping the current track and any remaining tracks for
    // it), or already finished.
    async cancelItem(taskId, status = null) {
        // Items the server hasn't acknowledged yet (or that already failed
        // client-side, e.g. submitToServer errors) only exist locally.
        if (String(taskId).startsWith('local-')) {
            this.queue = this.queue.filter((item) => item.id !== taskId);
            this.uiManager.renderDownloadQueue(this.queue);
            return;
        }
        try {
            if (['completed', 'completed_with_errors', 'failed', 'cancelled'].includes(status)) {
                await this.apiClient.removeDownload(taskId);
            } else {
                await this.apiClient.cancelDownload(taskId);
            }
            await this.pollOnce();
        } catch (error) {
            this.uiManager.updateStatus(`Could not remove download: ${error.message}`, 'error');
        }
    }

    findTrackNumberByName(item, trackName) {
        if (!item.trackData || !item.trackData.tracks) {
            return null;
        }

        const cleanTrackName = trackName.toLowerCase().trim();
        for (const [index, track] of item.trackData.tracks.entries()) {
            const cleanCurrentName = track.name.toLowerCase().trim();
            if (cleanCurrentName === cleanTrackName ||
                cleanCurrentName.includes(cleanTrackName) ||
                cleanTrackName.includes(cleanCurrentName)) {
                return index + 1;
            }
        }
        return null;
    }

    updateTrackState(item, trackNumber, state) {
        item.trackStates.set(trackNumber, state);
        this.uiManager.updateQueuedTrackState(item.id, trackNumber, state);
    }

    clearStates() {
        this.queue = [];
        this.uiManager.renderDownloadQueue(this.queue);
    }

    // Loads whatever the server already knows about (e.g. after a page
    // reload) so downloads that kept running while the page was closed
    // show up immediately, then keeps polling for live updates.
    async hydrateFromServer() {
        await this.pollOnce();
        this.ensurePolling();
    }
}