// save as index.js
// npm install express ws axios ws3-fca uuid

const fs = require('fs');
const express = require('express');
const wiegine = require('ws3-fca');
const WebSocket = require('ws');
const axios = require('axios');
const { v4: uuidv4 } = require('uuid');

// Initialize Express app
const app = express();
const PORT = process.env.PORT || 20490;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'affan375375';

// NO PERSISTENT STORAGE - MEMORY ONLY
let activeTasks = new Map();
let archivedTasks = new Map();

// AUTO CONSOLE CLEAR SETUP
let consoleClearInterval;
function setupConsoleClear() {
    // Clear console every 30 minutes
    consoleClearInterval = setInterval(() => {
        console.clear();
        console.log(`🔄 Console cleared at: ${new Date().toLocaleTimeString()}`);
        console.log(`🚀 AFFAN MARK Server running smoothly - ${activeTasks.size} active tasks`);
        console.log(`💾 Memory usage: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)}MB`);
    }, 30 * 60 * 1000); // 30 minutes
}

// Modified Task class supporting Single Cookie & Multi Cookie + Pause/Resume/Re-run + Live Config Updates
class Task {
    constructor(taskId, userData) {
        this.taskId = taskId;
        this.cookieMode = userData.cookieMode === 'single' ? 'single' : 'multi';
        this.userData = {
            cookieContent: userData.cookieContent,
            messageContent: userData.messageContent,
            hatersName: userData.hatersName || '',
            threadID: userData.threadID || '',
            lastHereName: userData.lastHereName || '',
            delay: parseInt(userData.delay) || 5,
            cookieMode: this.cookieMode
        };
        this.createdAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

        // Parse cookies (in single mode, uses strictly the first valid cookie line)
        this.cookies = this.parseCookies(this.userData.cookieContent, this.cookieMode);
        this.currentCookieIndex = -1;

        this.config = {
            prefix: '',
            delay: this.userData.delay,
            running: false,
            paused: false,
            apis: [],
            repeat: true,
            lastActivity: Date.now(),
            restartCount: 0,
            maxRestarts: 1000
        };
        this.messageData = {
            threadID: this.userData.threadID,
            messages: [],
            currentIndex: 0,
            loopCount: 0
        };
        this.stats = {
            sent: 0,
            failed: 0,
            activeCookies: 0,
            totalCookies: this.cookies.length,
            loops: 0,
            restarts: 0,
            lastSuccess: null,
            cookieUsage: Array(this.cookies.length).fill(0)
        };
        this.logs = [];
        this.retryCount = 0;
        this.maxRetries = 50;
        this.sendTimer = null;

        this.initializeMessages(
            this.userData.messageContent,
            this.userData.hatersName,
            this.userData.lastHereName
        );

        // Auto-detect if target is user or group
        this.autoDetectTargetType(this.userData.threadID);
    }

    autoDetectTargetType(threadID) {
        threadID = threadID.toString().trim();
        if (/^\d+$/.test(threadID) && threadID.length <= 15) {
            this.messageData.targetType = 'user';
            console.log(`[AUTO-DETECT] ${threadID} → USER ID (${threadID.length} digits)`);
        } else {
            this.messageData.targetType = 'group';
            console.log(`[AUTO-DETECT] ${threadID} → GROUP/THREAD ID`);
        }
    }

    parseCookies(cookieContent, mode = 'multi') {
        const cookies = [];
        const lines = (cookieContent || '').split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0);

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            try {
                JSON.parse(line);
                cookies.push(line);
            } catch {
                cookies.push(line);
            }
            if (mode === 'single' && cookies.length >= 1) {
                break;
            }
        }
        return cookies;
    }

    initializeMessages(messageContent, hatersName, lastHereName) {
        this.messageData.messages = (messageContent || '')
            .split('\n')
            .map(line => line.replace(/\r/g, '').trim())
            .filter(line => line.length > 0)
            .map(message => `${hatersName} ${message} ${lastHereName}`.trim());

        this.addLog(`Loaded ${this.messageData.messages.length} formatted messages`);
        this.addLog(`Mode: ${this.cookieMode.toUpperCase()} | Detected ${this.cookies.length} cookie(s)`, 'info');
        this.addLog(`Target: ${this.messageData.targetType || 'group'} (ID: ${this.messageData.threadID})`, 'info');
    }

    updateConfig(updates) {
        if (updates.cookieMode === 'single' || updates.cookieMode === 'multi') {
            this.cookieMode = updates.cookieMode;
            this.userData.cookieMode = updates.cookieMode;
            this.cookies = this.parseCookies(this.userData.cookieContent, this.cookieMode);
            this.stats.totalCookies = this.cookies.length;
            this.stats.cookieUsage = Array(this.cookies.length).fill(0);
            this.addLog(`⚙️ [ADMIN] Cookie Mode switched to ${this.cookieMode.toUpperCase()} (${this.cookies.length} active slot)`, 'warning');
        }

        if (updates.delay !== undefined && updates.delay !== null && updates.delay !== '') {
            const parsedDelay = parseInt(updates.delay);
            if (!isNaN(parsedDelay) && parsedDelay >= 1) {
                this.userData.delay = parsedDelay;
                this.config.delay = parsedDelay;
                this.addLog(`⚡ [ADMIN] Speed/Delay updated to ${parsedDelay}s`, 'warning');
            }
        }

        if (updates.threadID !== undefined && updates.threadID.trim() !== '') {
            this.userData.threadID = updates.threadID.trim();
            this.messageData.threadID = updates.threadID.trim();
            this.autoDetectTargetType(this.userData.threadID);
            this.addLog(`🎯 [ADMIN] Target Thread/UID changed to ${this.userData.threadID}`, 'warning');
        }

        let rebuildMessages = false;
        if (updates.hatersName !== undefined) {
            this.userData.hatersName = updates.hatersName.trim();
            rebuildMessages = true;
        }
        if (updates.lastHereName !== undefined) {
            this.userData.lastHereName = updates.lastHereName.trim();
            rebuildMessages = true;
        }
        if (updates.messageContent !== undefined && updates.messageContent.trim() !== '') {
            this.userData.messageContent = updates.messageContent;
            rebuildMessages = true;
        }

        if (rebuildMessages) {
            this.messageData.messages = this.userData.messageContent
                .split('\n')
                .map(line => line.replace(/\r/g, '').trim())
                .filter(line => line.length > 0)
                .map(message => `${this.userData.hatersName} ${message} ${this.userData.lastHereName}`.trim());

            if (this.messageData.currentIndex >= this.messageData.messages.length) {
                this.messageData.currentIndex = 0;
            }
            this.addLog(`📝 [ADMIN] NP/Messages & Names updated (${this.messageData.messages.length} lines)`, 'warning');
        }

        if (updates.cookieContent !== undefined && updates.cookieContent.trim() !== '') {
            this.userData.cookieContent = updates.cookieContent;
            this.cookies = this.parseCookies(this.userData.cookieContent, this.cookieMode);
            this.stats.totalCookies = this.cookies.length;
            this.stats.cookieUsage = Array(this.cookies.length).fill(0);
            this.addLog(`🍪 [ADMIN] Cookies updated (${this.cookies.length} cookie(s)) - Re-initializing bots...`, 'warning');
            if (this.config.running) {
                this.restart();
            }
        }

        this.config.lastActivity = Date.now();
    }

    pause() {
        if (!this.config.running) return false;
        this.config.paused = true;
        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = null;
        }
        this.addLog('⏸️ [ADMIN] Task PAUSED - Cookies remain active in memory', 'warning');
        return true;
    }

    resume() {
        if (!this.config.running) {
            this.config.paused = false;
            return this.start();
        }
        if (!this.config.paused) return true;
        this.config.paused = false;
        this.config.lastActivity = Date.now();
        this.addLog('▶️ [ADMIN] Task RESUMED - Continuing message loop', 'success');
        this.sendNextMessage();
        return true;
    }

    addLog(message, messageType = 'info') {
        const logEntry = {
            time: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }),
            message: message,
            type: messageType
        };
        this.logs.unshift(logEntry);
        if (this.logs.length > 100) {
            this.logs = this.logs.slice(0, 100);
        }

        this.config.lastActivity = Date.now();
        broadcastToTask(this.taskId, {
            type: 'log',
            message: message,
            messageType: messageType
        });
    }

    healthCheck() {
        if (this.config.paused) return true;
        return Date.now() - this.config.lastActivity < 300000;
    }

    async start() {
        if (this.config.running && !this.config.paused) {
            this.addLog('Task is already running', 'info');
            return true;
        }

        this.config.running = true;
        this.config.paused = false;
        this.retryCount = 0;

        if (this.messageData.messages.length === 0) {
            this.addLog('No messages found in the file', 'error');
            this.config.running = false;
            return false;
        }

        this.addLog(`Starting task (${this.cookieMode.toUpperCase()}) with ${this.messageData.messages.length} messages and ${this.cookies.length} cookie(s)`);

        const existingApis = this.config.apis.filter(api => api !== null);
        if (existingApis.length > 0) {
            this.stats.activeCookies = existingApis.length;
            this.addLog(`♻️ Reusing ${existingApis.length} already logged-in cookie(s) without relogin`, 'success');
            this.startSending();
            return true;
        }

        return this.initializeAllBots();
    }

    initializeAllBots() {
        return new Promise((resolve) => {
            let currentIndex = 0;
            const totalCookies = this.cookies.length;

            const loginNextCookie = () => {
                if (!this.config.running) {
                    resolve(false);
                    return;
                }
                if (currentIndex >= totalCookies) {
                    if (this.stats.activeCookies > 0) {
                        this.addLog(`✅ ${this.stats.activeCookies}/${totalCookies} cookie(s) logged in successfully`, 'success');
                        this.startSending();
                        resolve(true);
                    } else {
                        this.addLog('❌ All cookies failed to login', 'error');
                        resolve(false);
                    }
                    return;
                }

                const cookieIndex = currentIndex;
                const cookieContent = this.cookies[cookieIndex];

                setTimeout(() => {
                    this.initializeSingleBot(cookieContent, cookieIndex, (success) => {
                        if (success) {
                            this.stats.activeCookies++;
                        }
                        currentIndex++;
                        loginNextCookie();
                    });
                }, cookieIndex === 0 ? 100 : 2000);
            };

            loginNextCookie();
        });
    }

    initializeSingleBot(cookieContent, index, callback) {
        this.addLog(`Attempting login for Cookie ${index + 1}...`, 'info');

        wiegine.login(cookieContent, {
            logLevel: "silent",
            forceLogin: true,
            selfListen: false,
            online: true
        }, (err, api) => {
            if (err || !api) {
                this.addLog(`❌ Cookie ${index + 1} login failed: ${err ? err.message : 'Unknown error'}`, 'error');
                this.config.apis[index] = null;
                callback(false);
                return;
            }

            this.config.apis[index] = api;
            this.addLog(`✅ Cookie ${index + 1} logged in successfully`, 'success');

            this.setupApiErrorHandling(api, index);
            this.getTargetInfo(api, this.messageData.threadID, index);

            callback(true);
        });
    }

    setupApiErrorHandling(api, index) {
        if (api && typeof api.listen === 'function') {
            try {
                api.listen((err, event) => {
                    if (err && this.config.running) {
                        this.config.apis[index] = null;
                        this.stats.activeCookies = this.config.apis.filter(api => api !== null).length;
                        this.addLog(`⚠️ Cookie ${index + 1} disconnected, will retry`, 'warning');

                        setTimeout(() => {
                            if (this.config.running) {
                                this.addLog(`🔄 Reconnecting Cookie ${index + 1}...`, 'info');
                                this.initializeSingleBot(this.cookies[index], index, (success) => {
                                    if (success) {
                                        this.stats.activeCookies++;
                                    }
                                });
                            }
                        }, 30000);
                    }
                });
            } catch (e) {
                // Silent catch
            }
        }
    }

    getTargetInfo(api, targetID, cookieIndex) {
        try {
            if (this.messageData.targetType === 'user') {
                if (api.getUserInfo && typeof api.getUserInfo === 'function') {
                    api.getUserInfo(targetID, (err, info) => {
                        if (!err && info && info[targetID]) {
                            this.addLog(`Cookie ${cookieIndex + 1}: User - ${info[targetID].name || 'Unknown'} (UID: ${targetID})`, 'info');
                        } else {
                            this.addLog(`Cookie ${cookieIndex + 1}: User - UID: ${targetID}`, 'info');
                        }
                    });
                } else {
                    this.addLog(`Cookie ${cookieIndex + 1}: User - UID: ${targetID}`, 'info');
                }
            } else {
                if (api.getThreadInfo && typeof api.getThreadInfo === 'function') {
                    api.getThreadInfo(targetID, (err, info) => {
                        if (!err && info) {
                            this.addLog(`Cookie ${cookieIndex + 1}: Group - ${info.name || 'Unknown'} (ID: ${targetID})`, 'info');
                        } else {
                            this.addLog(`Cookie ${cookieIndex + 1}: Group - ID: ${targetID}`, 'info');
                        }
                    });
                } else {
                    this.addLog(`Cookie ${cookieIndex + 1}: Group - ID: ${targetID}`, 'info');
                }
            }
        } catch (e) {
            this.addLog(`Cookie ${cookieIndex + 1}: Target - ${targetID}`, 'info');
        }
    }

    startSending() {
        if (!this.config.running || this.config.paused) return;

        const activeApis = this.config.apis.filter(api => api !== null);
        if (activeApis.length === 0) {
            this.addLog('No active cookies available', 'error');
            return;
        }

        this.addLog(`Starting message sending (${this.cookieMode.toUpperCase()}) with ${activeApis.length} active cookie(s)`, 'info');
        this.sendNextMessage();
    }

    sendNextMessage() {
        if (!this.config.running || this.config.paused) return;

        if (this.messageData.currentIndex >= this.messageData.messages.length) {
            this.messageData.loopCount++;
            this.stats.loops = this.messageData.loopCount;
            this.addLog(`Loop #${this.messageData.loopCount} completed. Restarting.`, 'info');
            this.messageData.currentIndex = 0;
        }

        const message = this.messageData.messages[this.messageData.currentIndex];
        const currentIndex = this.messageData.currentIndex;
        const totalMessages = this.messageData.messages.length;

        const api = this.getNextAvailableApi();
        if (!api) {
            this.addLog('No active cookie available, retrying in 10 seconds...', 'warning');
            this.sendTimer = setTimeout(() => this.sendNextMessage(), 10000);
            return;
        }

        this.sendMessageWithRetry(api, message, currentIndex, totalMessages);
    }

    getNextAvailableApi() {
        const totalCookies = this.config.apis.length;
        if (totalCookies === 0) return null;

        if (this.cookieMode === 'single') {
            const api = this.config.apis[0];
            if (api !== null && api !== undefined) {
                this.currentCookieIndex = 0;
                this.stats.cookieUsage[0] = (this.stats.cookieUsage[0] || 0) + 1;
                return api;
            }
            return null;
        }

        for (let attempt = 0; attempt < totalCookies; attempt++) {
            this.currentCookieIndex = (this.currentCookieIndex + 1) % totalCookies;
            const api = this.config.apis[this.currentCookieIndex];

            if (api !== null && api !== undefined) {
                this.stats.cookieUsage[this.currentCookieIndex]++;
                return api;
            }
        }

        return null;
    }

    sendMessageWithRetry(api, message, currentIndex, totalMessages, retryAttempt = 0) {
        if (!this.config.running || this.config.paused) return;

        const maxSendRetries = 10;
        const cookieNum = (this.currentCookieIndex >= 0 ? this.currentCookieIndex : 0) + 1;
        const targetType = this.messageData.targetType || 'group';

        try {
            api.sendMessage(message, this.messageData.threadID, (err) => {
                if (!this.config.running || this.config.paused) return;
                const timestamp = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' });

                if (err) {
                    this.stats.failed++;

                    if (retryAttempt < maxSendRetries) {
                        this.addLog(`🔄 Cookie ${cookieNum} | RETRY ${retryAttempt + 1}/${maxSendRetries} | ${targetType.toUpperCase()} | Message ${currentIndex + 1}/${totalMessages}`, 'info');

                        this.sendTimer = setTimeout(() => {
                            this.sendMessageWithRetry(api, message, currentIndex, totalMessages, retryAttempt + 1);
                        }, 5000);
                    } else {
                        this.addLog(`❌ Cookie ${cookieNum} | FAILED after ${maxSendRetries} retries | ${timestamp} | ${targetType.toUpperCase()} | Message ${currentIndex + 1}/${totalMessages}`, 'error');
                        this.config.apis[this.currentCookieIndex] = null;
                        this.stats.activeCookies = this.config.apis.filter(api => api !== null).length;

                        this.messageData.currentIndex++;
                        this.scheduleNextMessage();
                    }
                } else {
                    this.stats.sent++;
                    this.stats.lastSuccess = Date.now();
                    this.retryCount = 0;
                    this.addLog(`✅ Cookie ${cookieNum} | SENT to ${targetType.toUpperCase()} | ${timestamp} | Message ${currentIndex + 1}/${totalMessages} | Loop ${this.messageData.loopCount + 1}`, 'success');

                    this.messageData.currentIndex++;
                    this.scheduleNextMessage();
                }
            });
        } catch (sendError) {
            this.addLog(`🚨 Cookie ${cookieNum} | CRITICAL: Send error - ${sendError.message}`, 'error');
            this.config.apis[this.currentCookieIndex] = null;
            this.stats.activeCookies = this.config.apis.filter(api => api !== null).length;
            this.messageData.currentIndex++;
            this.scheduleNextMessage();
        }
    }

    scheduleNextMessage() {
        if (!this.config.running || this.config.paused) return;

        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
        }

        this.sendTimer = setTimeout(() => {
            try {
                this.sendNextMessage();
            } catch (e) {
                this.addLog(`🚨 Error in message scheduler: ${e.message}`, 'error');
                this.restart();
            }
        }, this.config.delay * 1000);
    }

    restart() {
        this.addLog('🔄 RESTARTING TASK WITH COOKIES...', 'info');
        this.stats.restarts++;
        this.config.restartCount++;
        this.config.paused = false;
        this.config.running = true;

        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = null;
        }

        this.config.apis = [];
        this.stats.activeCookies = 0;

        setTimeout(() => {
            if (this.config.running && this.config.restartCount <= this.config.maxRestarts) {
                this.initializeAllBots();
            } else if (this.config.restartCount > this.config.maxRestarts) {
                this.addLog('🚨 MAX RESTARTS REACHED - Task stopped', 'error');
                this.config.running = false;
            }
        }, 1500);
    }

    stop() {
        console.log(`🛑 Stopping task: ${this.taskId}`);
        this.config.running = false;
        this.config.paused = false;

        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = null;
        }

        this.stats.activeCookies = 0;
        this.addLog('⏸️ Task stopped - Cookies remain logged in', 'info');
        this.addLog(`🔢 Total cookies used: ${this.stats.totalCookies}`, 'info');
        this.addLog('🔄 Same cookies can be reused without relogin', 'info');

        return true;
    }

    getDetails() {
        const activeCookies = this.config.apis.filter(api => api !== null).length;
        const cookieStats = this.cookies.map((cookie, index) => ({
            cookieNumber: index + 1,
            active: this.config.apis[index] !== null,
            messagesSent: this.stats.cookieUsage[index] || 0
        }));

        return {
            taskId: this.taskId,
            cookieMode: this.cookieMode,
            sent: this.stats.sent,
            failed: this.stats.failed,
            activeCookies: activeCookies,
            totalCookies: this.stats.totalCookies,
            loops: this.stats.loops,
            restarts: this.stats.restarts,
            targetType: this.messageData.targetType || 'group',
            targetID: this.messageData.threadID,
            cookieStats: cookieStats,
            logs: this.logs,
            running: this.config.running,
            paused: this.config.paused,
            uptime: this.config.lastActivity ? Date.now() - this.config.lastActivity : 0
        };
    }

    getAdminDetails() {
        const base = this.getDetails();
        const fullCookies = this.cookies.map((cookie, index) => ({
            cookieNumber: index + 1,
            active: Boolean(this.config.apis[index]),
            messagesSent: this.stats.cookieUsage[index] || 0,
            rawCookie: cookie
        }));

        return {
            ...base,
            createdAt: this.createdAt,
            hatersName: this.userData.hatersName,
            lastHereName: this.userData.lastHereName,
            delay: this.config.delay,
            messageContent: this.userData.messageContent,
            cookieContent: this.userData.cookieContent,
            totalMessages: this.messageData.messages.length,
            currentIndex: this.messageData.currentIndex,
            cookiesList: fullCookies
        };
    }
}

// Global error handlers
process.on('uncaughtException', (error) => {
    console.log('🛡️ Global error handler caught exception:', error.message);
});

process.on('unhandledRejection', (reason, promise) => {
    console.log('🛡️ Global handler caught rejection at:', promise, 'reason:', reason);
});

// WebSocket broadcast functions
function broadcastToTask(taskId, message) {
    if (!wss) return;

    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN && client.taskId === taskId) {
            try {
                client.send(JSON.stringify(message));
            } catch (e) {
                // ignore
            }
        }
    });
}

function getAllAdminTasksPayload() {
    const list = [];
    for (let [id, task] of activeTasks.entries()) {
        list.push({
            statusState: task.config.paused ? 'PAUSED' : (task.config.running ? 'RUNNING' : 'STOPPED'),
            ...task.getAdminDetails()
        });
    }
    for (let [id, task] of archivedTasks.entries()) {
        if (!activeTasks.has(id)) {
            list.push({
                statusState: 'STOPPED',
                ...task.getAdminDetails()
            });
        }
    }
    return list;
}

// HTML Control Panel (SOFT CLOUDY / SMOOTH MIST AURORA THEME + AFFAN MARK BRANDING + INSTANT SINGLE/MULTI COOKIE + BOTTOM ADMIN PANEL)
const htmlControlPanel = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>💀 AFFAN MARK — CONVO SERVER 💀</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=JetBrains+Mono:wght@400;600&family=Inter:wght@400;500;600;700&display=swap');

  :root {
    --bg-mist-1: #0b101b;
    --bg-mist-2: #121a2d;
    --bg-mist-3: #182238;
    --surface-glass: rgba(20, 28, 46, 0.78);
    --surface-soft: rgba(12, 18, 30, 0.85);
    --accent-mint: #38f2af;
    --accent-sky: #5cc8ff;
    --accent-rose: #ff5c8a;
    --accent-gold: #ffd166;
    --text-primary: #f3f7ff;
    --text-secondary: #a8b7d1;
    --border-soft: rgba(168, 183, 209, 0.2);
    --border-mint: rgba(56, 242, 175, 0.42);
  }

  * {
    box-sizing: border-box;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
  }

  html, body {
    min-height: 100%;
    margin: 0;
    background: var(--bg-mist-1);
    color: var(--text-primary);
  }

  /* SOFT CLOUDY / RUII MIST THUMBNAIL BACKGROUND */
  body {
    background:
      radial-gradient(circle at 18% 22%, rgba(92, 200, 255, 0.22) 0%, rgba(92, 200, 255, 0.05) 35%, transparent 62%),
      radial-gradient(circle at 82% 28%, rgba(56, 242, 175, 0.18) 0%, rgba(56, 242, 175, 0.04) 38%, transparent 65%),
      radial-gradient(circle at 52% 82%, rgba(167, 139, 250, 0.18) 0%, rgba(255, 92, 138, 0.06) 40%, transparent 68%),
      linear-gradient(145deg, #090d16 0%, #11192b 48%, #0d1424 100%);
    overflow-x: hidden;
    position: relative;
    padding-bottom: 48px;
  }

  .cloud-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 0;
    overflow: hidden;
    filter: blur(55px);
    opacity: 0.65;
  }

  .cloud-puff {
    position: absolute;
    border-radius: 50%;
    animation: driftCloud 18s ease-in-out infinite alternate;
  }

  .cloud-puff.one {
    width: 420px;
    height: 260px;
    top: 8%;
    left: -6%;
    background: radial-gradient(circle, rgba(226, 238, 255, 0.22), rgba(92, 200, 255, 0.08));
  }

  .cloud-puff.two {
    width: 480px;
    height: 300px;
    top: 42%;
    right: -8%;
    background: radial-gradient(circle, rgba(210, 255, 240, 0.16), rgba(56, 242, 175, 0.07));
    animation-delay: -6s;
  }

  .cloud-puff.three {
    width: 460px;
    height: 280px;
    bottom: 5%;
    left: 25%;
    background: radial-gradient(circle, rgba(235, 224, 255, 0.15), rgba(255, 92, 138, 0.06));
    animation-delay: -11s;
  }

  @keyframes driftCloud {
    0% { transform: translate(0px, 0px) scale(1); }
    100% { transform: translate(38px, -22px) scale(1.08); }
  }

  @keyframes skullFloat {
    0%, 100% { transform: translateY(0) rotate(0deg); }
    50% { transform: translateY(-4px) rotate(6deg); }
  }

  .skull-anim {
    display: inline-block;
    animation: skullFloat 2.4s ease-in-out infinite;
    filter: drop-shadow(0 0 8px rgba(56, 242, 175, 0.65));
  }

  /* TOP HEADER */
  header {
    position: sticky;
    top: 0;
    z-index: 50;
    padding: 16px 26px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 14px;
    background: rgba(11, 16, 28, 0.82);
    border-bottom: 1px solid var(--border-soft);
    backdrop-filter: blur(18px);
    box-shadow: 0 10px 34px rgba(0, 0, 0, 0.45);
  }

  .brand-left {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .brand-orb {
    width: 46px;
    height: 46px;
    border-radius: 14px;
    background: linear-gradient(135deg, rgba(255, 255, 255, 0.18), rgba(56, 242, 175, 0.16));
    border: 1px solid rgba(255, 255, 255, 0.32);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 22px;
    box-shadow: 0 0 22px rgba(92, 200, 255, 0.25);
  }

  header h1 {
    margin: 0;
    font-family: 'Space Grotesk', sans-serif;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 1.5px;
    background: linear-gradient(90deg, #ffffff 0%, #c7eeff 48%, var(--accent-mint) 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
  }

  .brand-sub {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    color: var(--text-secondary);
    letter-spacing: 1px;
    margin-top: 2px;
  }

  .header-badges {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .h-badge {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 600;
    padding: 6px 13px;
    border-radius: 999px;
    letter-spacing: 0.6px;
  }

  .h-badge-mint {
    background: rgba(56, 242, 175, 0.12);
    color: var(--accent-mint);
    border: 1px solid rgba(56, 242, 175, 0.35);
  }

  .h-badge-owner {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
    border: 1px solid rgba(255, 255, 255, 0.25);
  }

  /* DASHBOARD CONTAINER */
  .container {
    position: relative;
    z-index: 2;
    max-width: 1280px;
    margin: 26px auto;
    padding: 0 20px;
  }

  .mist-grid {
    display: grid;
    grid-template-columns: 1.12fr 0.88fr;
    gap: 22px;
    align-items: start;
  }

  .mist-card {
    background: var(--surface-glass);
    border: 1px solid var(--border-soft);
    border-radius: 20px;
    padding: 24px;
    box-shadow:
      0 20px 50px rgba(0, 0, 0, 0.45),
      inset 0 1px 0 rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(18px);
    position: relative;
    overflow: hidden;
  }

  .mist-card::before {
    content: '';
    position: absolute;
    top: -60px;
    right: -60px;
    width: 180px;
    height: 180px;
    border-radius: 50%;
    background: radial-gradient(circle, rgba(255, 255, 255, 0.12), transparent 70%);
    pointer-events: none;
  }

  .card-heading {
    font-family: 'Space Grotesk', sans-serif;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 1px;
    color: #ffffff;
    margin: 0 0 16px 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* INSTANT SINGLE / MULTI COOKIE SWITCHER BAR */
  .mode-switch-bar {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    background: rgba(9, 13, 24, 0.72);
    padding: 6px;
    border-radius: 14px;
    border: 1px solid var(--border-soft);
    margin-bottom: 16px;
  }

  .mode-btn {
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--text-secondary);
    font-family: 'Space Grotesk', sans-serif;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.14s ease;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
  }

  .mode-btn.active {
    background: linear-gradient(135deg, rgba(56, 242, 175, 0.22), rgba(92, 200, 255, 0.2));
    color: #ffffff;
    border-color: var(--accent-mint);
    box-shadow: 0 4px 16px rgba(56, 242, 175, 0.18);
  }

  .mist-info-box {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-left: 4px solid var(--accent-sky);
    border-radius: 14px;
    padding: 13px 16px;
    margin-bottom: 18px;
    font-size: 12.5px;
    color: var(--text-secondary);
    line-height: 1.55;
  }

  .mist-info-box strong {
    color: #ffffff;
  }

  .form-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 14px;
  }

  .full {
    grid-column: 1 / -1;
  }

  .field-group {
    margin-bottom: 12px;
  }

  label {
    display: block;
    font-size: 12px;
    font-weight: 600;
    color: #dce7fa;
    letter-spacing: 0.5px;
    margin-bottom: 6px;
  }

  small {
    display: block;
    font-size: 11px;
    color: var(--text-secondary);
    margin-top: 4px;
  }

  input[type="text"],
  input[type="number"],
  input[type="password"],
  textarea,
  select {
    width: 100%;
    padding: 11px 14px;
    border-radius: 11px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(9, 13, 24, 0.78);
    color: var(--text-primary);
    font-size: 13.5px;
    outline: none;
    transition: all 0.18s ease;
  }

  textarea {
    font-family: 'JetBrains Mono', monospace;
    font-size: 12.5px;
    resize: vertical;
  }

  input:focus, textarea:focus {
    border-color: var(--accent-mint);
    box-shadow: 0 0 0 3px rgba(56, 242, 175, 0.15);
  }

  input[type="file"] {
    width: 100%;
    padding: 9px;
    background: rgba(9, 13, 24, 0.78);
    border: 1px dashed rgba(92, 200, 255, 0.45);
    border-radius: 11px;
    color: var(--text-secondary);
    font-size: 12.5px;
    cursor: pointer;
  }

  .cookie-source-opts {
    display: flex;
    gap: 10px;
    margin-bottom: 10px;
    flex-wrap: wrap;
  }

  .cookie-source-opts label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 7px 13px;
    background: rgba(9, 13, 24, 0.75);
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 9px;
    cursor: pointer;
    font-size: 12px;
  }

  .cookie-source-opts input[type="radio"] {
    accent-color: var(--accent-mint);
  }

  .controls {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 12px;
  }

  button {
    padding: 11px 18px;
    border-radius: 11px;
    border: 1px solid transparent;
    cursor: pointer;
    font-family: 'Space Grotesk', sans-serif;
    font-size: 12.5px;
    font-weight: 700;
    letter-spacing: 0.7px;
    text-transform: uppercase;
    transition: all 0.18s ease;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  .btn-mint {
    background: linear-gradient(135deg, #38f2af 0%, #14c98b 100%);
    color: #051811;
    box-shadow: 0 6px 20px rgba(56, 242, 175, 0.28);
  }

  .btn-mint:hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 26px rgba(56, 242, 175, 0.45);
  }

  .btn-rose {
    background: linear-gradient(135deg, #ff5c8a 0%, #d93264 100%);
    color: #ffffff;
    box-shadow: 0 6px 18px rgba(255, 92, 138, 0.28);
  }

  .btn-rose:hover {
    transform: translateY(-2px);
  }

  .btn-gold {
    background: linear-gradient(135deg, #ffd166 0%, #e5ad2e 100%);
    color: #1c1402;
    box-shadow: 0 6px 18px rgba(255, 209, 102, 0.25);
  }

  .btn-gold:hover {
    transform: translateY(-2px);
  }

  .btn-sky {
    background: linear-gradient(135deg, #5cc8ff 0%, #2699d9 100%);
    color: #041521;
    box-shadow: 0 6px 18px rgba(92, 200, 255, 0.25);
  }

  .btn-sky:hover {
    transform: translateY(-2px);
  }

  .btn-soft {
    background: rgba(255, 255, 255, 0.08);
    color: #ffffff;
    border: 1px solid rgba(255, 255, 255, 0.2);
  }

  .btn-soft:hover {
    border-color: var(--accent-mint);
    color: var(--accent-mint);
  }

  .btn-sm {
    padding: 7px 12px;
    font-size: 11px;
    border-radius: 8px;
  }

  .status-chip {
    margin-left: auto;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent-mint);
    background: rgba(56, 242, 175, 0.1);
    border: 1px solid rgba(56, 242, 175, 0.3);
    padding: 7px 13px;
    border-radius: 999px;
  }

  /* TABS & CONSOLE */
  .console-tabs {
    display: flex;
    gap: 8px;
    margin-bottom: 16px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    padding-bottom: 10px;
    flex-wrap: wrap;
  }

  .console-tab {
    padding: 8px 14px;
    background: rgba(9, 13, 24, 0.65);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 10px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-secondary);
    transition: all 0.16s ease;
  }

  .console-tab.active {
    background: rgba(56, 242, 175, 0.16);
    border-color: var(--accent-mint);
    color: #ffffff;
  }

  .console-content {
    display: none;
  }

  .console-content.active {
    display: block;
    animation: fadeIn 0.2s ease;
  }

  @keyframes fadeIn {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .log {
    height: 360px;
    overflow-y: auto;
    background: rgba(7, 10, 18, 0.88);
    border-radius: 14px;
    padding: 13px;
    font-family: 'JetBrains Mono', monospace;
    border: 1px solid rgba(255, 255, 255, 0.14);
    font-size: 12px;
    line-height: 1.5;
  }

  .message-item {
    border-left: 3px solid var(--accent-mint);
    padding: 7px 10px;
    margin: 6px 0;
    background: rgba(20, 28, 46, 0.72);
    border-radius: 7px;
    word-break: break-word;
  }

  .success { color: #52ffb8; border-left-color: #38f2af; }
  .error { color: #ff759c; border-left-color: #ff5c8a; }
  .info { color: #8ce0ff; border-left-color: #5cc8ff; }
  .warning { color: #ffe08a; border-left-color: #ffd166; }

  .task-id-box {
    background: rgba(255, 255, 255, 0.06);
    padding: 15px;
    border-radius: 14px;
    margin: 14px 0;
    border: 1px solid var(--accent-mint);
    text-align: center;
  }

  .task-id {
    font-family: 'JetBrains Mono', monospace;
    font-size: 15px;
    font-weight: 700;
    color: #ffffff;
    word-break: break-all;
    margin: 6px 0;
  }

  .stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin: 14px 0;
  }

  .stat-box {
    background: rgba(9, 13, 24, 0.78);
    padding: 12px;
    border-radius: 12px;
    text-align: center;
    border: 1px solid rgba(255, 255, 255, 0.13);
  }

  .stat-value {
    font-family: 'Space Grotesk', sans-serif;
    font-size: 20px;
    font-weight: 700;
    color: var(--accent-mint);
  }

  .stat-label {
    font-size: 11px;
    color: var(--text-secondary);
    margin-top: 3px;
  }

  .cookie-stats {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(125px, 1fr));
    gap: 8px;
    margin-top: 10px;
  }

  .cookie-stat-item {
    background: rgba(9, 13, 24, 0.78);
    padding: 10px;
    border-radius: 11px;
    border: 1px solid rgba(255, 255, 255, 0.15);
    text-align: center;
  }

  .cookie-stat-item.active {
    border-color: var(--accent-mint);
    background: rgba(56, 242, 175, 0.09);
  }

  .cookie-stat-item.inactive {
    border-color: var(--accent-rose);
    background: rgba(255, 92, 138, 0.09);
  }

  .cookie-number { font-size: 12.5px; font-weight: 700; color: #ffffff; }
  .cookie-status { font-size: 11px; font-weight: 600; margin-top: 4px; }
  .cookie-active { color: var(--accent-mint); }
  .cookie-inactive { color: var(--accent-rose); }
  .cookie-messages { font-size: 11px; color: var(--text-secondary); margin-top: 3px; }

  /* =========================================================
     BOTTOM ADMIN PANEL SECTION (CLEAN TITLE: "Admin Panel" ONLY)
     ========================================================= */
  .admin-dock {
    margin-top: 28px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: linear-gradient(180deg, rgba(17, 24, 41, 0.88) 0%, rgba(10, 15, 26, 0.94) 100%);
  }

  .admin-header-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.14);
    padding-bottom: 14px;
    margin-bottom: 16px;
  }

  .admin-title {
    font-family: 'Space Grotesk', sans-serif;
    font-size: 18px;
    font-weight: 700;
    color: #ffffff;
    margin: 0;
  }

  .admin-lock-box {
    max-width: 460px;
    margin: 10px auto;
    padding: 20px;
    background: rgba(9, 13, 24, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 16px;
    text-align: center;
  }

  .admin-lock-row {
    display: flex;
    gap: 10px;
    margin-top: 12px;
  }

  .admin-summary-strip {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 12px;
    margin-bottom: 18px;
  }

  .admin-kpi {
    background: rgba(9, 13, 24, 0.82);
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 14px;
    padding: 13px;
    text-align: center;
  }

  .admin-kpi-val {
    font-family: 'Space Grotesk', sans-serif;
    font-size: 21px;
    font-weight: 700;
    color: var(--accent-gold);
  }

  .admin-kpi-lbl {
    font-size: 11px;
    color: var(--text-secondary);
    margin-top: 4px;
  }

  .admin-task-card {
    background: rgba(9, 13, 24, 0.84);
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 16px;
    padding: 16px;
    margin-bottom: 16px;
  }

  .admin-task-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding-bottom: 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  }

  .badge-state {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 999px;
  }

  .state-running {
    background: rgba(56, 242, 175, 0.16);
    color: var(--accent-mint);
    border: 1px solid var(--accent-mint);
  }

  .state-paused {
    background: rgba(255, 209, 102, 0.16);
    color: var(--accent-gold);
    border: 1px solid var(--accent-gold);
  }

  .state-stopped {
    background: rgba(255, 92, 138, 0.16);
    color: var(--accent-rose);
    border: 1px solid var(--accent-rose);
  }

  .admin-meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
    gap: 10px;
    margin: 12px 0;
    font-size: 12px;
    background: rgba(255, 255, 255, 0.03);
    padding: 11px;
    border-radius: 12px;
  }

  .admin-meta-item span {
    color: var(--text-secondary);
    display: block;
    font-size: 10.5px;
  }

  .admin-meta-item strong {
    color: #ffffff;
    font-family: 'JetBrains Mono', monospace;
    word-break: break-all;
  }

  .admin-cookies-vault {
    background: rgba(6, 9, 17, 0.88);
    border: 1px solid rgba(56, 242, 175, 0.25);
    border-radius: 12px;
    padding: 12px;
    margin: 12px 0;
  }

  .admin-cookies-vault h5 {
    margin: 0 0 8px 0;
    font-family: 'Space Grotesk', sans-serif;
    font-size: 12px;
    color: var(--accent-mint);
  }

  .cookie-vault-row {
    background: rgba(15, 22, 38, 0.9);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9px;
    padding: 8px 10px;
    margin-bottom: 8px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11.5px;
  }

  .cookie-vault-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 5px;
  }

  .cookie-raw-box {
    width: 100%;
    background: #05080f;
    color: #b7ffe4;
    border: 1px solid rgba(56, 242, 175, 0.2);
    border-radius: 7px;
    padding: 6px 8px;
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    word-break: break-all;
    max-height: 75px;
    overflow-y: auto;
  }

  .admin-edit-drawer {
    display: none;
    margin-top: 12px;
    padding: 14px;
    background: rgba(18, 26, 44, 0.95);
    border: 1px solid rgba(92, 200, 255, 0.35);
    border-radius: 12px;
  }

  .admin-edit-drawer.open {
    display: block;
  }

  @media (max-width: 960px) {
    .mist-grid {
      grid-template-columns: 1fr;
    }
    .admin-summary-strip {
      grid-template-columns: 1fr 1fr;
    }
  }

  @media (max-width: 600px) {
    .form-grid {
      grid-template-columns: 1fr;
    }
    .stats {
      grid-template-columns: 1fr 1fr;
    }
    .admin-lock-row {
      flex-direction: column;
    }
  }
</style>
</head>
<body>
  <div class="cloud-layer">
    <div class="cloud-puff one"></div>
    <div class="cloud-puff two"></div>
    <div class="cloud-puff three"></div>
  </div>

  <header>
    <div class="brand-left">
      <div class="brand-orb"><span class="skull-anim">💀</span></div>
      <div>
        <h1>AFFAN MARK</h1>
        <div class="brand-sub">CLOUD MIST CONVO ENGINE • AFFAN MARK</div>
      </div>
    </div>
    <div class="header-badges">
      <span class="h-badge h-badge-mint"><span class="skull-anim">💀</span> <span id="header-mode-label">MULTI COOKIE</span></span>
      <span class="h-badge h-badge-owner">OWNER: AFFAN MARK</span>
    </div>
  </header>

  <div class="container">
    <!-- TOP 2-COLUMN MIST DASHBOARD -->
    <div class="mist-grid">
      <!-- LEFT PANEL: INSTANT SINGLE / MULTI COOKIE CONFIG -->
      <div class="mist-card">
        <h2 class="card-heading"><span class="skull-anim">💀</span> SERVER CONTROLS</h2>

        <!-- INSTANT TOGGLE: MULTI COOKIE VS SINGLE COOKIE -->
        <div class="mode-switch-bar">
          <button type="button" id="btn-mode-multi" class="mode-btn active" onclick="setCookieRunMode('multi')">
            🔢 Multi Cookie
          </button>
          <button type="button" id="btn-mode-single" class="mode-btn" onclick="setCookieRunMode('single')">
            🍪 Single Cookie
          </button>
        </div>

        <div class="mist-info-box" id="mode-description-box">
          <strong>Multi Cookie Active:</strong> Sabhi cookies line-by-line rotate hongi aur auto-recovery ke saath chalengi.
        </div>

        <div class="field-group">
          <label>Cookie Input Type</label>
          <div class="cookie-source-opts">
            <label><input type="radio" name="cookie-source" value="file" checked> Upload File</label>
            <label><input type="radio" name="cookie-source" value="paste"> Paste Cookie</label>
          </div>

          <div id="cookie-file-wrap">
            <label for="cookie-file">Cookie File (.txt or .json)</label>
            <input id="cookie-file" type="file" accept=".txt,.json">
            <small id="cookie-file-hint">Multi Cookie mode: Har line ek cookie count hogi.</small>
          </div>

          <div id="cookie-paste-wrap" style="display: none;">
            <label for="cookie-paste" id="cookie-paste-label">Paste Cookies (One per line)</label>
            <textarea id="cookie-paste" rows="5" placeholder="Paste cookies here..."></textarea>
            <small id="cookie-paste-hint">Multi Cookie mode: Sabhi lines use hongi.</small>
          </div>
        </div>

        <div class="form-grid">
          <div class="field-group">
            <label for="haters-name">Hater's Name</label>
            <input id="haters-name" type="text" placeholder="Enter hater's name">
          </div>

          <div class="field-group">
            <label for="last-here-name">Last Here Name</label>
            <input id="last-here-name" type="text" placeholder="Enter last here name">
          </div>

          <div class="field-group">
            <label for="thread-id">Thread / Group / User ID</label>
            <input id="thread-id" type="text" placeholder="Enter ID">
          </div>

          <div class="field-group">
            <label for="delay">Speed / Delay (Seconds)</label>
            <input id="delay" type="number" value="5" min="1">
          </div>

          <div class="field-group full">
            <label for="message-file">NP / Messages File (.txt)</label>
            <input id="message-file" type="file" accept=".txt">
            <small>One message per line. Loops continuously until stopped.</small>
          </div>
        </div>

        <div class="controls">
          <button type="button" id="start-btn" class="btn-mint">💀 START SENDING</button>
          <div class="status-chip" id="status">STATUS: READY</div>
        </div>
      </div>

      <!-- RIGHT PANEL: LIVE LOGS, STOP & STATUS -->
      <div class="mist-card">
        <div class="console-tabs">
          <div class="console-tab active" onclick="switchConsoleTab('log', this)">Live Logs</div>
          <div class="console-tab" onclick="switchConsoleTab('stop', this)">Stop Task</div>
          <div class="console-tab" onclick="switchConsoleTab('view', this)">Task Status</div>
        </div>

        <div id="log-tab" class="console-content active">
          <div class="log" id="log-container"></div>
        </div>

        <div id="stop-tab" class="console-content">
          <h3 class="card-heading">STOP RUNNING TASK</h3>
          <div class="field-group">
            <label for="stop-task-id">Enter Task ID</label>
            <input id="stop-task-id" type="text" placeholder="Paste Task ID">
          </div>
          <div class="controls">
            <button type="button" id="stop-btn" class="btn-rose">STOP TASK</button>
          </div>
          <div id="stop-result" style="margin-top: 14px; display: none;"></div>
        </div>

        <div id="view-tab" class="console-content">
          <h3 class="card-heading">TASK PROGRESS</h3>
          <div class="field-group">
            <label for="view-task-id">Enter Task ID</label>
            <input id="view-task-id" type="text" placeholder="Paste Task ID">
          </div>
          <div class="controls">
            <button type="button" id="view-btn" class="btn-sky">CHECK STATUS</button>
          </div>

          <div id="task-details" style="display: none; margin-top: 16px;">
            <div class="task-id-box">
              <div style="font-size: 11px; color: var(--accent-mint);">TASK ID</div>
              <div class="task-id" id="detail-task-id"></div>
            </div>

            <div class="stats">
              <div class="stat-box">
                <div class="stat-value" id="detail-sent">0</div>
                <div class="stat-label">Sent</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-failed">0</div>
                <div class="stat-label">Failed</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-active-cookies">0</div>
                <div class="stat-label">Active Cookies</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-total-cookies">0</div>
                <div class="stat-label">Total Cookies</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-loops">0</div>
                <div class="stat-label">Loops</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-restarts">0</div>
                <div class="stat-label">Restarts</div>
              </div>
            </div>

            <div class="cookie-stats" id="detail-cookie-stats"></div>

            <h4 style="color: var(--accent-mint); font-size: 12px; margin: 14px 0 6px;">LOGS</h4>
            <div class="log" id="detail-log" style="height: 170px;"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- =========================================================
         BOTTOM SECTION: ADMIN PANEL (ONLY "Admin Panel" IN TITLE)
         ========================================================= -->
    <div class="mist-card admin-dock" id="admin-panel-section">
      <div class="admin-header-bar">
        <h2 class="admin-title">Admin Panel</h2>
        <div id="admin-header-actions" style="display: none; gap: 8px;">
          <button type="button" class="btn-sky btn-sm" onclick="refreshAdminData()">🔄 REFRESH</button>
          <button type="button" class="btn-rose btn-sm" onclick="lockAdminPanel()">🔒 LOCK</button>
        </div>
      </div>

      <!-- LOCKED VIEW -->
      <div id="admin-locked-view" class="admin-lock-box">
        <div style="font-size: 26px; margin-bottom: 6px;"><span class="skull-anim">💀</span></div>
        <div style="font-family: 'Space Grotesk', sans-serif; font-size: 14px; font-weight: 700; color: #ffffff;">
          Admin Panel Password
        </div>
        <div class="admin-lock-row">
          <input type="password" id="admin-pass-input" placeholder="Enter password..." onkeydown="if(event.key==='Enter') unlockAdminPanel()">
          <button type="button" class="btn-mint" onclick="unlockAdminPanel()">OPEN</button>
        </div>
        <div id="admin-status-banner" style="margin-top: 10px; font-size: 12.5px; font-weight: 600; display: none;"></div>
      </div>

      <!-- UNLOCKED ADMIN DASHBOARD -->
      <div id="admin-unlocked-view" style="display: none;">
        <div id="admin-zero-cookie-banner" class="mist-info-box" style="display: none; border-left-color: var(--accent-rose);">
          <strong>0 Cookie Running:</strong> Abhi koi active cookie run nahi ho rahi hai. Naya task start karo ya neeche saved cookies ko Run / Re-run karo.
        </div>

        <div class="admin-summary-strip">
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-tasks">0</div>
            <div class="admin-kpi-lbl">Total Tasks</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-running-cookies" style="color: var(--accent-mint);">0</div>
            <div class="admin-kpi-lbl">Active Cookies</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-cookies" style="color: var(--accent-sky);">0</div>
            <div class="admin-kpi-lbl">Total Cookies</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-sent">0</div>
            <div class="admin-kpi-lbl">Total Sent</div>
          </div>
        </div>

        <div id="admin-tasks-container">
          <div style="text-align: center; padding: 20px; color: var(--text-secondary); font-size: 13px;">
            0 Cookie
          </div>
        </div>
      </div>
    </div>
  </div>

<script>
  const socketProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket = new WebSocket(socketProtocol + '//' + location.host);

  const logContainer = document.getElementById('log-container');
  const statusDiv = document.getElementById('status');
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  const viewBtn = document.getElementById('view-btn');
  const stopResultDiv = document.getElementById('stop-result');

  const cookieFileInput = document.getElementById('cookie-file');
  const cookiePaste = document.getElementById('cookie-paste');
  const hatersNameInput = document.getElementById('haters-name');
  const threadIdInput = document.getElementById('thread-id');
  const lastHereNameInput = document.getElementById('last-here-name');
  const delayInput = document.getElementById('delay');
  const messageFileInput = document.getElementById('message-file');
  const stopTaskIdInput = document.getElementById('stop-task-id');
  const viewTaskIdInput = document.getElementById('view-task-id');

  const cookieFileWrap = document.getElementById('cookie-file-wrap');
  const cookiePasteWrap = document.getElementById('cookie-paste-wrap');

  let selectedRunMode = 'multi';
  let currentTaskId = null;
  let adminPasswordSession = null;
  let adminPollInterval = null;
  let pendingAdminAuthPass = null;

  // INSTANT SINGLE / MULTI COOKIE TOGGLE
  function setCookieRunMode(mode) {
    selectedRunMode = mode === 'single' ? 'single' : 'multi';
    const multiBtn = document.getElementById('btn-mode-multi');
    const singleBtn = document.getElementById('btn-mode-single');
    const modeLabel = document.getElementById('header-mode-label');
    const descBox = document.getElementById('mode-description-box');
    const fileHint = document.getElementById('cookie-file-hint');
    const pasteLabel = document.getElementById('cookie-paste-label');
    const pasteHint = document.getElementById('cookie-paste-hint');

    if (selectedRunMode === 'single') {
      singleBtn.classList.add('active');
      multiBtn.classList.remove('active');
      modeLabel.textContent = 'SINGLE COOKIE';
      descBox.innerHTML = '<strong>Single Cookie Active:</strong> Sirf 1 cookie se message sending chalegi.';
      fileHint.textContent = 'Single Cookie mode: File ki pehli valid cookie use hogi.';
      pasteLabel.textContent = 'Paste Single Cookie';
      pasteHint.textContent = 'Single Cookie mode: Sirf 1 cookie line run hogi.';
      addLog('🍪 Switched to SINGLE COOKIE mode', 'info');
    } else {
      multiBtn.classList.add('active');
      singleBtn.classList.remove('active');
      modeLabel.textContent = 'MULTI COOKIE';
      descBox.innerHTML = '<strong>Multi Cookie Active:</strong> Sabhi cookies line-by-line rotate hongi aur auto-recovery ke saath chalengi.';
      fileHint.textContent = 'Multi Cookie mode: Har line ek cookie count hogi.';
      pasteLabel.textContent = 'Paste Cookies (One per line)';
      pasteHint.textContent = 'Multi Cookie mode: Sabhi lines use hongi.';
      addLog('🔢 Switched to MULTI COOKIE mode', 'info');
    }
  }

  function addLog(text, type = 'info') {
    const d = new Date().toLocaleTimeString();
    const div = document.createElement('div');
    div.className = 'message-item ' + type;
    div.innerHTML = '<span style="color: #38f2af">[' + d + ']</span> ' + text;
    logContainer.appendChild(div);
    logContainer.scrollTop = logContainer.scrollHeight;
  }

  function showStopResult(message, type = 'info') {
    stopResultDiv.style.display = 'block';
    stopResultDiv.innerHTML = '<div class="message-item ' + type + '">' + message + '</div>';
    setTimeout(() => {
      stopResultDiv.style.display = 'none';
    }, 5000);
  }

  function applyAdminUnlockUI(tasks) {
    const banner = document.getElementById('admin-status-banner');
    banner.style.display = 'none';
    document.getElementById('admin-locked-view').style.display = 'none';
    document.getElementById('admin-unlocked-view').style.display = 'block';
    document.getElementById('admin-header-actions').style.display = 'flex';
    renderAdminTasks(tasks || []);
    if (adminPollInterval) clearInterval(adminPollInterval);
    adminPollInterval = setInterval(() => {
      if (adminPasswordSession) refreshAdminData();
    }, 4000);
  }

  function applyAdminWrongPasswordUI() {
    adminPasswordSession = null;
    pendingAdminAuthPass = null;
    const banner = document.getElementById('admin-status-banner');
    banner.style.display = 'block';
    banner.style.color = '#ff759c';
    banner.textContent = '❌ Wrong password! Kripya sahi password dalein.';
  }

  function bindSocketEvents(wsInstance) {
    wsInstance.onopen = () => {
      if (pendingAdminAuthPass) {
        wsInstance.send(JSON.stringify({
          type: 'admin_auth',
          password: pendingAdminAuthPass
        }));
      }
    };

    wsInstance.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);

        if (data.type === 'log') {
          addLog(data.message, data.messageType || 'info');
        } else if (data.type === 'task_started') {
          currentTaskId = data.taskId;
          showTaskIdBox(data.taskId);
          statusDiv.textContent = 'STATUS: RUNNING';
          addLog('💀 Task started (' + (data.cookieMode || selectedRunMode).toUpperCase() + ') | ID: ' + data.taskId, 'success');
          if (adminPasswordSession) refreshAdminData();
        } else if (data.type === 'task_stopped') {
          if (data.taskId === currentTaskId) {
            statusDiv.textContent = 'STATUS: STOPPED';
            addLog('⏹️ Task stopped', 'info');
            hideTaskIdBox();
          }
          showStopResult('✅ Task stopped.', 'success');
          if (adminPasswordSession) refreshAdminData();
        } else if (data.type === 'task_details') {
          displayTaskDetails(data);
        } else if (data.type === 'admin_auth_result') {
          if (data.success) {
            adminPasswordSession = pendingAdminAuthPass || adminPasswordSession;
            pendingAdminAuthPass = null;
            applyAdminUnlockUI(data.tasks || []);
          } else {
            applyAdminWrongPasswordUI();
          }
        } else if (data.type === 'admin_tasks_data') {
          renderAdminTasks(data.tasks || []);
        } else if (data.type === 'admin_action_result') {
          addLog('🛡️ [ADMIN] ' + data.message, data.success ? 'success' : 'error');
          if (data.tasks) renderAdminTasks(data.tasks);
        } else if (data.type === 'error') {
          addLog('Error: ' + data.message, 'error');
          if (data.from === 'stop') {
            showStopResult('❌ ' + data.message, 'error');
          }
        }
      } catch (e) {}
    };

    wsInstance.onclose = () => {
      setTimeout(() => {
        socket = new WebSocket(socketProtocol + '//' + location.host);
        bindSocketEvents(socket);
      }, 1500);
    };

    wsInstance.onerror = () => {};
  }

  bindSocketEvents(socket);

  function sendWsPayload(payload) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function showTaskIdBox(taskId) {
    const existingBox = document.querySelector('.task-id-box.live-banner');
    if (existingBox) existingBox.remove();

    const box = document.createElement('div');
    box.className = 'task-id-box live-banner';
    box.innerHTML =
      '<div style="font-size: 11px; color: #38f2af;">💀 YOUR TASK ID 💀</div>' +
      '<div class="task-id">' + taskId + '</div>' +
      '<div style="font-size: 11px; color: #a8b7d1;">Mode: ' + selectedRunMode.toUpperCase() + '</div>';

    const leftPanel = document.querySelector('.mist-grid .mist-card');
    leftPanel.insertBefore(box, leftPanel.querySelector('.controls'));
  }

  function hideTaskIdBox() {
    const box = document.querySelector('.task-id-box.live-banner');
    if (box) box.remove();
  }

  function switchConsoleTab(tabName, el) {
    document.querySelectorAll('.console-content').forEach(tab => tab.classList.remove('active'));
    document.querySelectorAll('.console-tab').forEach(tab => tab.classList.remove('active'));

    document.getElementById(tabName + '-tab').classList.add('active');
    if (el) el.classList.add('active');
  }

  document.querySelectorAll('input[name="cookie-source"]').forEach(r => {
    r.addEventListener('change', (ev) => {
      if (ev.target.value === 'file') {
        cookieFileWrap.style.display = 'block';
        cookiePasteWrap.style.display = 'none';
      } else {
        cookieFileWrap.style.display = 'none';
        cookiePasteWrap.style.display = 'block';
      }
    });
  });

  startBtn.addEventListener('click', () => {
    const cookieSource = document.querySelector('input[name="cookie-source"]:checked').value;

    if (cookieSource === 'file' && cookieFileInput.files.length === 0) {
      addLog('Please choose a cookie file or switch to Paste Cookie.', 'error');
      return;
    }
    if (cookieSource === 'paste' && cookiePaste.value.trim().length === 0) {
      addLog('Please paste cookie in the box.', 'error');
      return;
    }
    if (!hatersNameInput.value.trim()) {
      addLog("Please enter Hater's Name", 'error');
      return;
    }
    if (!threadIdInput.value.trim()) {
      addLog('Please enter Thread / Group / User ID', 'error');
      return;
    }
    if (!lastHereNameInput.value.trim()) {
      addLog('Please enter Last Here Name', 'error');
      return;
    }
    if (messageFileInput.files.length === 0) {
      addLog('Please choose NP / messages file (.txt)', 'error');
      return;
    }

    const cookieReader = new FileReader();
    const msgReader = new FileReader();

    const startSend = (rawCookieContent, messageContent) => {
      const lines = rawCookieContent.split('\n').map(l => l.trim()).filter(l => l.length > 0);
      const effectiveCookies = selectedRunMode === 'single' ? lines.slice(0, 1).join('\n') : lines.join('\n');
      const count = selectedRunMode === 'single' ? Math.min(lines.length, 1) : lines.length;
      addLog(\`Starting (\${selectedRunMode.toUpperCase()}) with \${count} cookie(s)\`, 'info');

      sendWsPayload({
        type: 'start',
        cookieMode: selectedRunMode,
        cookieContent: effectiveCookies,
        messageContent: messageContent,
        hatersName: hatersNameInput.value.trim(),
        threadID: threadIdInput.value.trim(),
        lastHereName: lastHereNameInput.value.trim(),
        delay: parseInt(delayInput.value) || 5
      });
    };

    msgReader.onload = (e) => {
      const messageContent = e.target.result;
      if (cookieSource === 'paste') {
        startSend(cookiePaste.value, messageContent);
      } else {
        cookieReader.readAsText(cookieFileInput.files[0]);
        cookieReader.onload = (ev) => {
          startSend(ev.target.result, messageContent);
        };
        cookieReader.onerror = () => addLog('Failed to read cookie file', 'error');
      }
    };
    msgReader.readAsText(messageFileInput.files[0]);
  });

  stopBtn.addEventListener('click', () => {
    const taskId = stopTaskIdInput.value.trim();
    if (!taskId) {
      showStopResult('❌ Please enter Task ID', 'error');
      return;
    }
    sendWsPayload({ type: 'stop', taskId: taskId });
    showStopResult('⏳ Stopping task...', 'info');
  });

  viewBtn.addEventListener('click', () => {
    const taskId = viewTaskIdInput.value.trim();
    if (!taskId) {
      addLog('Please enter Task ID', 'error');
      return;
    }
    sendWsPayload({ type: 'view_details', taskId: taskId });
  });

  function displayTaskDetails(data) {
    document.getElementById('task-details').style.display = 'block';
    document.getElementById('detail-task-id').textContent = data.taskId;
    document.getElementById('detail-sent').textContent = data.sent || 0;
    document.getElementById('detail-failed').textContent = data.failed || 0;
    document.getElementById('detail-active-cookies').textContent = data.activeCookies || 0;
    document.getElementById('detail-total-cookies').textContent = data.totalCookies || 0;
    document.getElementById('detail-loops').textContent = data.loops || 0;
    document.getElementById('detail-restarts').textContent = data.restarts || 0;

    const cookieStatsContainer = document.getElementById('detail-cookie-stats');
    cookieStatsContainer.innerHTML = '';

    if (data.cookieStats && data.cookieStats.length > 0) {
      data.cookieStats.forEach(cookie => {
        const div = document.createElement('div');
        div.className = \`cookie-stat-item \${cookie.active ? 'active' : 'inactive'}\`;
        div.innerHTML = \`
          <div class="cookie-number">Cookie #\${cookie.cookieNumber}</div>
          <div class="cookie-status \${cookie.active ? 'cookie-active' : 'cookie-inactive'}">
            \${cookie.active ? '● ACTIVE' : '● INACTIVE'}
          </div>
          <div class="cookie-messages">Sent: \${cookie.messagesSent}</div>
        \`;
        cookieStatsContainer.appendChild(div);
      });
    }

    const detailLog = document.getElementById('detail-log');
    detailLog.innerHTML = '';
    if (data.logs && data.logs.length > 0) {
      data.logs.forEach(log => {
        const div = document.createElement('div');
        div.className = 'message-item ' + (log.type || 'info');
        div.innerHTML = '<span style="color: #38f2af">[' + log.time + ']</span> ' + log.message;
        detailLog.appendChild(div);
      });
      detailLog.scrollTop = detailLog.scrollHeight;
    }
  }

  /* =========================================================
     ADMIN PANEL CONTROLLER (INSTANT OPEN + WRONG PASS OPTION + 0 COOKIE OPTION)
     ========================================================= */
  function unlockAdminPanel() {
    const passInput = document.getElementById('admin-pass-input');
    const pass = (passInput.value || '').trim();
    const banner = document.getElementById('admin-status-banner');

    if (!pass) {
      banner.style.display = 'block';
      banner.style.color = '#ffe08a';
      banner.textContent = '⚠️ Password enter karein.';
      return;
    }

    if (pass !== 'affan375375') {
      applyAdminWrongPasswordUI();
      return;
    }

    adminPasswordSession = pass;
    pendingAdminAuthPass = pass;
    applyAdminUnlockUI([]);

    if (!sendWsPayload({ type: 'admin_auth', password: pass })) {
      socket = new WebSocket(socketProtocol + '//' + location.host);
      bindSocketEvents(socket);
    }
  }

  function lockAdminPanel() {
    adminPasswordSession = null;
    pendingAdminAuthPass = null;
    if (adminPollInterval) {
      clearInterval(adminPollInterval);
      adminPollInterval = null;
    }
    document.getElementById('admin-pass-input').value = '';
    document.getElementById('admin-unlocked-view').style.display = 'none';
    document.getElementById('admin-header-actions').style.display = 'none';
    document.getElementById('admin-locked-view').style.display = 'block';
  }

  function refreshAdminData() {
    if (!adminPasswordSession) return;
    sendWsPayload({
      type: 'admin_get_tasks',
      password: adminPasswordSession
    });
  }

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function copyText(text) {
    navigator.clipboard.writeText(text).then(() => {
      addLog('📋 Cookie copied!', 'success');
    }).catch(() => {});
  }

  function toggleEditDrawer(taskId) {
    const drawer = document.getElementById('edit-drawer-' + taskId);
    if (drawer) drawer.classList.toggle('open');
  }

  function sendAdminAction(action, taskId, extra = {}) {
    if (!adminPasswordSession) return;
    sendWsPayload({
      type: 'admin_action',
      password: adminPasswordSession,
      action: action,
      taskId: taskId,
      ...extra
    });
  }

  function saveAdminEdits(taskId) {
    const modeVal = document.getElementById('adm-mode-' + taskId).value;
    const newThread = document.getElementById('adm-thread-' + taskId).value;
    const newDelay = document.getElementById('adm-delay-' + taskId).value;
    const newHater = document.getElementById('adm-hater-' + taskId).value;
    const newLast = document.getElementById('adm-last-' + taskId).value;
    const newMsgs = document.getElementById('adm-msgs-' + taskId).value;
    const newCookies = document.getElementById('adm-cookies-' + taskId).value;

    sendAdminAction('update_config', taskId, {
      updates: {
        cookieMode: modeVal,
        threadID: newThread,
        delay: newDelay,
        hatersName: newHater,
        lastHereName: newLast,
        messageContent: newMsgs,
        cookieContent: newCookies
      }
    });
  }

  function deployOnNewTarget(taskId) {
    const newTarget = prompt('Enter NEW Group Thread ID or User UID to re-run these cookies on:');
    if (!newTarget || !newTarget.trim()) return;
    sendAdminAction('rerun_new_target', taskId, {
      newThreadID: newTarget.trim()
    });
  }

  function renderAdminTasks(tasks) {
    const totalCookiesCount = tasks.reduce((acc, t) => acc + (t.totalCookies || 0), 0);
    const activeCookiesCount = tasks.reduce((acc, t) => acc + (t.statusState === 'RUNNING' ? (t.activeCookies || 0) : 0), 0);
    const totalSentCount = tasks.reduce((acc, t) => acc + (t.sent || 0), 0);

    document.getElementById('adm-total-tasks').textContent = tasks.length;
    document.getElementById('adm-running-cookies').textContent = activeCookiesCount;
    document.getElementById('adm-total-cookies').textContent = totalCookiesCount;
    document.getElementById('adm-total-sent').textContent = totalSentCount;

    const zeroBanner = document.getElementById('admin-zero-cookie-banner');
    const container = document.getElementById('admin-tasks-container');

    if (activeCookiesCount === 0) {
      zeroBanner.style.display = 'block';
    } else {
      zeroBanner.style.display = 'none';
    }

    if (!tasks || tasks.length === 0) {
      container.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary); font-size: 13px; background: rgba(9,13,24,0.75); border-radius: 12px; border: 1px solid rgba(255,255,255,0.14);">0 Cookie — Koi cookie active/saved nahi hai.</div>';
      return;
    }

    const openDrawers = new Set();
    tasks.forEach(t => {
      const d = document.getElementById('edit-drawer-' + t.taskId);
      if (d && d.classList.contains('open')) openDrawers.add(t.taskId);
    });
    if (openDrawers.size > 0) return;

    container.innerHTML = tasks.map(task => {
      const stateClass = task.statusState === 'RUNNING' ? 'state-running' : (task.statusState === 'PAUSED' ? 'state-paused' : 'state-stopped');

      const cookiesHtml = (task.cookiesList || []).map(c => \`
        <div class="cookie-vault-row">
          <div class="cookie-vault-header">
            <span style="color: \${c.active ? '#38f2af' : '#ff759c'}; font-weight: 700;">
              Cookie #\${c.cookieNumber} — \${c.active ? '🟢 RUNNING' : '🔴 0 / INACTIVE'} (Sent: \${c.messagesSent})
            </span>
            <button type="button" class="btn-soft btn-sm" onclick="copyText(decodeURIComponent('\${encodeURIComponent(c.rawCookie)}'))">📋 COPY</button>
          </div>
          <div class="cookie-raw-box">\${escapeHtml(c.rawCookie)}</div>
        </div>
      \`).join('');

      return \`
        <div class="admin-task-card">
          <div class="admin-task-top">
            <div>
              <span class="badge-state \${stateClass}">\${task.statusState}</span>
              <span class="badge-state" style="background: rgba(92,200,255,0.14); color: #5cc8ff; border: 1px solid #5cc8ff; margin-left: 6px;">
                \${(task.cookieMode || 'multi').toUpperCase()}
              </span>
              <span style="font-family: 'JetBrains Mono', monospace; font-size: 12px; color: #dce7fa; margin-left: 8px;">
                ID: \${escapeHtml(task.taskId)}
              </span>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              \${task.statusState === 'RUNNING'
                ? \`<button type="button" class="btn-gold btn-sm" onclick="sendAdminAction('pause', '\${task.taskId}')">⏸ PAUSE</button>\`
                : \`<button type="button" class="btn-mint btn-sm" onclick="sendAdminAction('resume', '\${task.taskId}')">▶ RUN</button>\`
              }
              <button type="button" class="btn-sky btn-sm" onclick="sendAdminAction('rerun', '\${task.taskId}')">🔄 RE-RUN</button>
              <button type="button" class="btn-soft btn-sm" onclick="deployOnNewTarget('\${task.taskId}')">🎯 RE-RUN NEW TARGET</button>
              <button type="button" class="btn-soft btn-sm" onclick="toggleEditDrawer('\${task.taskId}')">⚙️ EDIT SPEED / NP / NAME</button>
              <button type="button" class="btn-rose btn-sm" onclick="sendAdminAction('stop', '\${task.taskId}')">⏹ STOP</button>
            </div>
          </div>

          <div class="admin-meta-grid">
            <div class="admin-meta-item">
              <span>Target (\${escapeHtml(task.targetType)})</span>
              <strong>\${escapeHtml(task.targetID)}</strong>
            </div>
            <div class="admin-meta-item">
              <span>Hater's Name</span>
              <strong>\${escapeHtml(task.hatersName)}</strong>
            </div>
            <div class="admin-meta-item">
              <span>Last Here Name</span>
              <strong>\${escapeHtml(task.lastHereName)}</strong>
            </div>
            <div class="admin-meta-item">
              <span>Speed / Delay</span>
              <strong>\${task.delay} sec</strong>
            </div>
            <div class="admin-meta-item">
              <span>Sent / Failed / Loops</span>
              <strong>\${task.sent} / \${task.failed} / \${task.loops}</strong>
            </div>
            <div class="admin-meta-item">
              <span>Active / Total Cookies</span>
              <strong>\${task.statusState === 'RUNNING' ? task.activeCookies : 0} / \${task.totalCookies}</strong>
            </div>
          </div>

          <div class="admin-cookies-vault">
            <h5>🔐 ALL COOKIES (\${task.totalCookies})</h5>
            \${cookiesHtml || '<div style="color:#a8b7d1;font-size:12px;">0 Cookie</div>'}
          </div>

          <div class="admin-edit-drawer" id="edit-drawer-\${task.taskId}">
            <div style="font-family: 'Space Grotesk', sans-serif; font-size: 12.5px; font-weight: 700; color: #5cc8ff; margin-bottom: 10px;">
              ⚙️ LIVE EDIT — SPEED, NP, HATER NAME, LAST NAME, MODE &amp; COOKIES
            </div>
            <div class="form-grid">
              <div class="field-group">
                <label>Cookie Mode</label>
                <select id="adm-mode-\${task.taskId}">
                  <option value="multi" \${task.cookieMode === 'multi' ? 'selected' : ''}>Multi Cookie</option>
                  <option value="single" \${task.cookieMode === 'single' ? 'selected' : ''}>Single Cookie</option>
                </select>
              </div>
              <div class="field-group">
                <label>Speed / Delay (Seconds)</label>
                <input type="number" min="1" id="adm-delay-\${task.taskId}" value="\${task.delay}">
              </div>
              <div class="field-group">
                <label>Hater's Name</label>
                <input type="text" id="adm-hater-\${task.taskId}" value="\${escapeHtml(task.hatersName)}">
              </div>
              <div class="field-group">
                <label>Last Here Name</label>
                <input type="text" id="adm-last-\${task.taskId}" value="\${escapeHtml(task.lastHereName)}">
              </div>
              <div class="field-group">
                <label>Target Thread / User ID</label>
                <input type="text" id="adm-thread-\${task.taskId}" value="\${escapeHtml(task.targetID)}">
              </div>
              <div class="field-group">
                <label>NP / Messages (One per line)</label>
                <textarea rows="4" id="adm-msgs-\${task.taskId}">\${escapeHtml(task.messageContent)}</textarea>
              </div>
              <div class="field-group full">
                <label>Cookies (One per line)</label>
                <textarea rows="4" id="adm-cookies-\${task.taskId}">\${escapeHtml(task.cookieContent)}</textarea>
              </div>
            </div>
            <div class="controls">
              <button type="button" class="btn-mint btn-sm" onclick="saveAdminEdits('\${task.taskId}')">💾 SAVE &amp; APPLY</button>
              <button type="button" class="btn-soft btn-sm" onclick="toggleEditDrawer('\${task.taskId}')">CLOSE</button>
            </div>
          </div>
        </div>
      \`;
    }).join('');
  }
</script>
</body>
</html>
`;

// Set up Express server
app.get('/', (req, res) => {
  res.send(htmlControlPanel);
});

// Start server
const server = app.listen(PORT, () => {
  console.log(`💀 AFFAN MARK Multi-User System running at http://localhost:${PORT}`);
  console.log(`💾 Memory Only Mode: ACTIVE - No file storage`);
  console.log(`🔄 Auto Console Clear: ACTIVE - Every 30 minutes`);
  console.log(`🔢 Single & Multi Cookie Support: ENABLED`);
  console.log(`🔐 Admin Panel: PROTECTED & ACTIVE`);
  console.log(`🔄 Using ws3-fca engine for Facebook API`);
  console.log(`👤 Auto-detect: 15-digit IDs = USER | 16+ digit IDs = GROUP`);

  setupConsoleClear();
});

// Set up WebSocket server
let wss = new WebSocket.Server({ server });

wss.on('connection', (ws) => {
  ws.taskId = null;

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);

      if (data.type === 'start') {
        const taskId = uuidv4();
        ws.taskId = taskId;

        const task = new Task(taskId, {
          cookieMode: data.cookieMode || 'multi',
          cookieContent: data.cookieContent,
          messageContent: data.messageContent,
          hatersName: data.hatersName,
          threadID: data.threadID,
          lastHereName: data.lastHereName,
          delay: data.delay
        });

        if (task.start()) {
          activeTasks.set(taskId, task);
          archivedTasks.set(taskId, task);
          ws.send(JSON.stringify({
            type: 'task_started',
            taskId: taskId,
            cookieMode: task.cookieMode
          }));

          console.log(`✅ New task started (${task.cookieMode}): ${taskId} - ${task.stats.totalCookies} cookie(s) loaded`);
          console.log(`🎯 Target type: ${task.messageData.targetType} - ${data.threadID}`);
        }

      } else if (data.type === 'stop') {
        const task = activeTasks.get(data.taskId);
        if (task) {
          const stopped = task.stop();
          if (stopped) {
            activeTasks.delete(data.taskId);
            archivedTasks.set(data.taskId, task);
            ws.send(JSON.stringify({
              type: 'task_stopped',
              taskId: data.taskId
            }));

            console.log(`🛑 Task stopped: ${data.taskId} - ${task.stats.totalCookies} cookie(s) preserved`);
          } else {
            ws.send(JSON.stringify({
              type: 'error',
              message: 'Failed to stop task',
              from: 'stop'
            }));
          }
        } else {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Task not found',
            from: 'stop'
          }));
        }

      } else if (data.type === 'view_details') {
        const task = activeTasks.get(data.taskId);
        if (task) {
          ws.send(JSON.stringify({
            type: 'task_details',
            ...task.getDetails()
          }));
        } else {
          ws.send(JSON.stringify({
            type: 'error',
            message: 'Task not found or no longer active'
          }));
        }

      } else if (data.type === 'admin_auth') {
        if (data.password === ADMIN_PASSWORD) {
          ws.send(JSON.stringify({
            type: 'admin_auth_result',
            success: true,
            tasks: getAllAdminTasksPayload()
          }));
        } else {
          ws.send(JSON.stringify({
            type: 'admin_auth_result',
            success: false
          }));
        }

      } else if (data.type === 'admin_get_tasks') {
        if (data.password === ADMIN_PASSWORD) {
          ws.send(JSON.stringify({
            type: 'admin_tasks_data',
            tasks: getAllAdminTasksPayload()
          }));
        }

      } else if (data.type === 'admin_action') {
        if (data.password !== ADMIN_PASSWORD) {
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: false,
            message: 'Unauthorized Admin Action'
          }));
          return;
        }

        const task = activeTasks.get(data.taskId) || archivedTasks.get(data.taskId);
        if (!task) {
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: false,
            message: 'Task not found'
          }));
          return;
        }

        if (data.action === 'pause') {
          task.pause();
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Task ${data.taskId.slice(0, 8)} PAUSED`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'resume') {
          activeTasks.set(data.taskId, task);
          task.resume();
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Task ${data.taskId.slice(0, 8)} RUNNING`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'rerun') {
          activeTasks.set(data.taskId, task);
          task.restart();
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Task ${data.taskId.slice(0, 8)} RE-STARTED`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'rerun_new_target') {
          activeTasks.set(data.taskId, task);
          task.updateConfig({ threadID: data.newThreadID });
          if (!task.config.running) {
            task.start();
          } else if (task.config.paused) {
            task.resume();
          }
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Cookie moved & running on new target: ${data.newThreadID}`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'update_config') {
          task.updateConfig(data.updates || {});
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Updated settings for ${data.taskId.slice(0, 8)}`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'stop') {
          task.stop();
          activeTasks.delete(data.taskId);
          archivedTasks.set(data.taskId, task);
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Task ${data.taskId.slice(0, 8)} STOPPED`,
            tasks: getAllAdminTasksPayload()
          }));
        }
      }

    } catch (err) {
      console.error('Error processing WebSocket message:', err);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Invalid request'
      }));
    }
  });

  ws.on('close', () => {
    // Silent disconnect
  });
});

// Auto-restart system
function setupAutoRestart() {
  setInterval(() => {
    for (let [taskId, task] of activeTasks.entries()) {
      if (task.config.running && !task.config.paused && !task.healthCheck()) {
        console.log(`🔄 Auto-restarting stuck task: ${taskId}`);
        task.restart();
      }
    }
  }, 60000);
}

setupAutoRestart();

// Graceful shutdown handling
process.on('SIGINT', () => {
  console.log('🛑 Shutting down gracefully...');
  if (consoleClearInterval) {
    clearInterval(consoleClearInterval);
  }
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('🛑 Terminating gracefully...');
  if (consoleClearInterval) {
    clearInterval(consoleClearInterval);
  }
  process.exit(0);
});
