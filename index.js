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
let archivedTasks = new Map(); // Stores stopped/completed tasks so Admin can re-run or move them anytime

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

// Modified Task class to handle multiple cookies + Pause/Resume/Re-run + Live Config Updates
class Task {
    constructor(taskId, userData) {
        this.taskId = taskId;
        this.userData = {
            cookieContent: userData.cookieContent,
            messageContent: userData.messageContent,
            hatersName: userData.hatersName || '',
            threadID: userData.threadID || '',
            lastHereName: userData.lastHereName || '',
            delay: parseInt(userData.delay) || 5
        };
        this.createdAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

        // Parse multiple cookies from userData
        this.cookies = this.parseCookies(this.userData.cookieContent);
        this.currentCookieIndex = -1; // Start from -1 taki first message pe 0 index mile

        this.config = {
            prefix: '',
            delay: this.userData.delay,
            running: false,
            paused: false,
            apis: [], // Array to hold multiple APIs for multiple cookies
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
            cookieUsage: Array(this.cookies.length).fill(0) // Track usage per cookie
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

    // Auto-detect if target is user or group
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

    // Parse multiple cookies from content
    parseCookies(cookieContent) {
        const cookies = [];
        const lines = cookieContent.split('\n')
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
        }
        return cookies;
    }

    initializeMessages(messageContent, hatersName, lastHereName) {
        this.messageData.messages = messageContent
            .split('\n')
            .map(line => line.replace(/\r/g, '').trim())
            .filter(line => line.length > 0)
            .map(message => `${hatersName} ${message} ${lastHereName}`.trim());

        this.addLog(`Loaded ${this.messageData.messages.length} formatted messages`);
        this.addLog(`Detected ${this.cookies.length} cookies in file`, 'info');
        this.addLog(`Target: ${this.messageData.targetType || 'group'} (ID: ${this.messageData.threadID})`, 'info');
    }

    // Live update settings from Admin Panel (Speed, NP/Messages, Hater's Name, Last Here Name, Thread ID, Cookies)
    updateConfig(updates) {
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
            this.cookies = this.parseCookies(this.userData.cookieContent);
            this.stats.totalCookies = this.cookies.length;
            this.stats.cookieUsage = Array(this.cookies.length).fill(0);
            this.addLog(`🍪 [ADMIN] Cookies updated (${this.cookies.length} cookies) - Re-initializing bots...`, 'warning');
            if (this.config.running) {
                this.restart();
            }
        }

        this.config.lastActivity = Date.now();
    }

    // Pause task without logging out cookies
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

    // Resume paused task immediately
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
        if (this.config.paused) return true; // Do not auto-restart if intentionally paused by admin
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

        this.addLog(`Starting task with ${this.messageData.messages.length} messages and ${this.cookies.length} cookies`);

        // If APIs are already logged in (e.g. after stop/re-run with same cookies), reuse them if valid
        const existingApis = this.config.apis.filter(api => api !== null);
        if (existingApis.length > 0) {
            this.stats.activeCookies = existingApis.length;
            this.addLog(`♻️ Reusing ${existingApis.length} already logged-in cookies without relogin`, 'success');
            this.startSending();
            return true;
        }

        // Initialize all cookies
        return this.initializeAllBots();
    }

    // Initialize all bots for all cookies with sequential login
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
                        this.addLog(`✅ ${this.stats.activeCookies}/${totalCookies} cookies logged in successfully`, 'success');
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
                }, cookieIndex * 2000);
            };

            loginNextCookie();
        });
    }

    // Initialize single bot with better error handling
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

    // Get target info based on auto-detected type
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

    // Start sending messages with multiple cookies
    startSending() {
        if (!this.config.running || this.config.paused) return;

        const activeApis = this.config.apis.filter(api => api !== null);
        if (activeApis.length === 0) {
            this.addLog('No active cookies available', 'error');
            return;
        }

        this.addLog(`Starting message sending with ${activeApis.length} active cookies`, 'info');
        this.sendNextMessage();
    }

    // Send messages with cookie rotation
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

    // Get next available API (proper round-robin)
    getNextAvailableApi() {
        const totalCookies = this.config.apis.length;

        for (let attempt = 0; attempt < totalCookies; attempt++) {
            this.currentCookieIndex = (this.currentCookieIndex + 1) % totalCookies;
            const api = this.config.apis[this.currentCookieIndex];

            if (api !== null) {
                this.stats.cookieUsage[this.currentCookieIndex]++;
                return api;
            }
        }

        return null;
    }

    // Send message with retry
    sendMessageWithRetry(api, message, currentIndex, totalMessages, retryAttempt = 0) {
        if (!this.config.running || this.config.paused) return;

        const maxSendRetries = 10;
        const cookieNum = this.currentCookieIndex + 1;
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
        this.addLog('🔄 RESTARTING TASK WITH ALL COOKIES...', 'info');
        this.stats.restarts++;
        this.config.restartCount++;
        this.config.paused = false;
        this.config.running = true;

        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = null;
        }

        // Clear all APIs
        this.config.apis = [];
        this.stats.activeCookies = 0;

        setTimeout(() => {
            if (this.config.running && this.config.restartCount <= this.config.maxRestarts) {
                this.initializeAllBots();
            } else if (this.config.restartCount > this.config.maxRestarts) {
                this.addLog('🚨 MAX RESTARTS REACHED - Task stopped', 'error');
                this.config.running = false;
            }
        }, 3000);
    }

    stop() {
        console.log(`🛑 Stopping task: ${this.taskId}`);
        this.config.running = false;
        this.config.paused = false;

        if (this.sendTimer) {
            clearTimeout(this.sendTimer);
            this.sendTimer = null;
        }

        // NO LOGOUT - ONLY STOP THE TASK (APIs preserved in memory for instant admin re-run!)
        this.stats.activeCookies = 0;
        this.addLog('⏸️ Task stopped by user - IDs remain logged in', 'info');
        this.addLog(`🔢 Total cookies used: ${this.stats.totalCookies}`, 'info');
        this.addLog('🔄 You can use same cookies again without relogin', 'info');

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

    // Full sensitive details ONLY for authenticated Admin Panel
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

// HTML Control Panel (NEW DARK CYBERPUNK OBSIDIAN-EMERALD & CRIMSON THEME + AFFAN MARK BRANDING + BOTTOM ADMIN PANEL)
const htmlControlPanel = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>💀 AFFAN MARK — MULTI-COOKIE CONVO SERVER 💀</title>
<style>
  @import url('https://fonts.googleapis.com/css2?family=Orbitron:wght@600;800;900&family=JetBrains+Mono:wght@400;600&family=Inter:wght@400;500;600;700&display=swap');

  :root {
    --bg-void: #050608;
    --bg-surface: #0b0e14;
    --bg-card: rgba(13, 17, 26, 0.92);
    --bg-input: #07090e;
    --neon-emerald: #00f59b;
    --neon-crimson: #ff2a5f;
    --neon-amber: #ffb800;
    --neon-cyan: #00d4ff;
    --text-main: #eef2f7;
    --text-muted: #8b9bb4;
    --border-dim: rgba(0, 245, 155, 0.22);
    --border-glow: rgba(0, 245, 155, 0.55);
  }

  * {
    box-sizing: border-box;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
  }

  html, body {
    min-height: 100%;
    margin: 0;
    background-color: var(--bg-void);
    color: var(--text-main);
  }

  body {
    background-image:
      radial-gradient(circle at 12% 15%, rgba(0, 245, 155, 0.08) 0%, transparent 38%),
      radial-gradient(circle at 88% 80%, rgba(255, 42, 95, 0.09) 0%, transparent 42%),
      linear-gradient(rgba(0, 245, 155, 0.035) 1px, transparent 1px),
      linear-gradient(90deg, rgba(0, 245, 155, 0.035) 1px, transparent 1px);
    background-size: 100% 100%, 100% 100%, 34px 34px, 34px 34px;
    overflow-x: hidden;
    position: relative;
    padding-bottom: 40px;
  }

  .matrix-particles {
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 0;
    overflow: hidden;
  }

  .ember {
    position: absolute;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: var(--neon-emerald);
    box-shadow: 0 0 8px var(--neon-emerald);
    animation: rise linear infinite;
    opacity: 0.45;
  }

  @keyframes rise {
    0% {
      transform: translateY(105vh) scale(0.8);
      opacity: 0;
    }
    25% {
      opacity: 0.6;
    }
    100% {
      transform: translateY(-10vh) scale(1.2);
      opacity: 0;
    }
  }

  @keyframes skullFloat {
    0%, 100% { transform: translateY(0) rotate(0deg); }
    50% { transform: translateY(-4px) rotate(6deg); }
  }

  .skull-anim {
    display: inline-block;
    animation: skullFloat 2.4s ease-in-out infinite;
    filter: drop-shadow(0 0 8px rgba(0, 245, 155, 0.7));
  }

  /* TOP NAVBAR HEADER */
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
    background: rgba(7, 9, 14, 0.92);
    border-bottom: 1px solid var(--border-dim);
    backdrop-filter: blur(14px);
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.75);
  }

  .brand-left {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .brand-badge {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: linear-gradient(135deg, rgba(0, 245, 155, 0.16), rgba(255, 42, 95, 0.18));
    border: 1px solid var(--neon-emerald);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 22px;
    box-shadow: 0 0 18px rgba(0, 245, 155, 0.25);
  }

  header h1 {
    margin: 0;
    font-family: 'Orbitron', sans-serif;
    font-size: 22px;
    font-weight: 900;
    letter-spacing: 2px;
    background: linear-gradient(90deg, #ffffff 0%, var(--neon-emerald) 60%, var(--neon-cyan) 100%);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    text-shadow: 0 0 24px rgba(0, 245, 155, 0.25);
  }

  .brand-tagline {
    font-size: 11px;
    color: var(--text-muted);
    letter-spacing: 1.5px;
    text-transform: uppercase;
    margin-top: 2px;
    font-family: 'JetBrains Mono', monospace;
  }

  .header-pills {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .pill-tag {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 600;
    padding: 6px 12px;
    border-radius: 6px;
    letter-spacing: 0.6px;
    text-transform: uppercase;
  }

  .pill-server {
    background: rgba(0, 245, 155, 0.1);
    color: var(--neon-emerald);
    border: 1px solid rgba(0, 245, 155, 0.35);
  }

  .pill-owner {
    background: rgba(255, 42, 95, 0.12);
    color: #ff6b8e;
    border: 1px solid rgba(255, 42, 95, 0.4);
  }

  /* MAIN DASHBOARD GRID LAYOUT */
  .container {
    position: relative;
    z-index: 2;
    max-width: 1320px;
    margin: 24px auto;
    padding: 0 20px;
  }

  .dashboard-grid {
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    gap: 22px;
    align-items: start;
  }

  .panel {
    background: var(--bg-card);
    border: 1px solid var(--border-dim);
    border-radius: 14px;
    padding: 22px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(10px);
    position: relative;
  }

  .panel::before {
    content: '';
    position: absolute;
    top: 0;
    left: 20px;
    right: 20px;
    height: 2px;
    background: linear-gradient(90deg, transparent, var(--neon-emerald), var(--neon-crimson), transparent);
    opacity: 0.75;
  }

  .section-title {
    font-family: 'Orbitron', sans-serif;
    font-size: 14px;
    font-weight: 800;
    letter-spacing: 1.4px;
    color: var(--neon-emerald);
    text-transform: uppercase;
    margin: 0 0 16px 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .multi-cookie-banner {
    background: linear-gradient(135deg, rgba(0, 245, 155, 0.08), rgba(0, 212, 255, 0.06));
    border: 1px solid rgba(0, 245, 155, 0.28);
    border-left: 4px solid var(--neon-emerald);
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 18px;
  }

  .multi-cookie-banner h4 {
    margin: 0 0 6px 0;
    font-family: 'Orbitron', sans-serif;
    font-size: 12px;
    letter-spacing: 1px;
    color: var(--neon-emerald);
  }

  .multi-cookie-banner p {
    margin: 4px 0;
    font-size: 12.5px;
    color: var(--text-muted);
    line-height: 1.5;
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
    color: #c7d4e8;
    text-transform: uppercase;
    letter-spacing: 0.7px;
    margin-bottom: 6px;
  }

  small {
    display: block;
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 4px;
  }

  input[type="text"],
  input[type="number"],
  input[type="password"],
  textarea,
  select {
    width: 100%;
    padding: 11px 13px;
    border-radius: 8px;
    border: 1px solid rgba(139, 155, 180, 0.25);
    background: var(--bg-input);
    color: var(--text-main);
    font-size: 13.5px;
    outline: none;
    transition: all 0.22s ease;
  }

  textarea {
    font-family: 'JetBrains Mono', monospace;
    font-size: 12.5px;
    resize: vertical;
  }

  input:focus, textarea:focus {
    border-color: var(--neon-emerald);
    box-shadow: 0 0 0 3px rgba(0, 245, 155, 0.14);
  }

  input[type="file"] {
    width: 100%;
    padding: 9px;
    background: var(--bg-input);
    border: 1px dashed rgba(0, 245, 155, 0.4);
    border-radius: 8px;
    color: var(--text-muted);
    font-size: 12.5px;
    cursor: pointer;
  }

  .cookie-opts {
    display: flex;
    gap: 12px;
    margin-bottom: 10px;
  }

  .cookie-opts label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    padding: 6px 12px;
    background: var(--bg-input);
    border: 1px solid rgba(139, 155, 180, 0.22);
    border-radius: 6px;
    cursor: pointer;
    font-size: 12px;
    text-transform: none;
  }

  .cookie-opts input[type="radio"] {
    accent-color: var(--neon-emerald);
  }

  .controls {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: center;
    margin-top: 10px;
  }

  button {
    padding: 11px 18px;
    border-radius: 8px;
    border: 1px solid transparent;
    cursor: pointer;
    font-family: 'Orbitron', sans-serif;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.9px;
    text-transform: uppercase;
    transition: all 0.2s ease;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }

  .btn-primary {
    background: linear-gradient(135deg, #00f59b 0%, #00b874 100%);
    color: #03140d;
    box-shadow: 0 4px 18px rgba(0, 245, 155, 0.3);
  }

  .btn-primary:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 24px rgba(0, 245, 155, 0.5);
  }

  .btn-danger {
    background: linear-gradient(135deg, #ff2a5f 0%, #c81441 100%);
    color: #ffffff;
    box-shadow: 0 4px 16px rgba(255, 42, 95, 0.3);
  }

  .btn-danger:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 22px rgba(255, 42, 95, 0.5);
  }

  .btn-amber {
    background: linear-gradient(135deg, #ffb800 0%, #d99100 100%);
    color: #140d00;
    box-shadow: 0 4px 16px rgba(255, 184, 0, 0.28);
  }

  .btn-amber:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 22px rgba(255, 184, 0, 0.45);
  }

  .btn-cyan {
    background: linear-gradient(135deg, #00d4ff 0%, #0095b8 100%);
    color: #021217;
    box-shadow: 0 4px 16px rgba(0, 212, 255, 0.28);
  }

  .btn-cyan:hover {
    transform: translateY(-2px);
    box-shadow: 0 6px 22px rgba(0, 212, 255, 0.45);
  }

  .btn-ghost {
    background: rgba(255, 255, 255, 0.05);
    color: var(--text-main);
    border: 1px solid rgba(139, 155, 180, 0.3);
  }

  .btn-ghost:hover {
    border-color: var(--neon-emerald);
    color: var(--neon-emerald);
  }

  .btn-sm {
    padding: 7px 12px;
    font-size: 10.5px;
    border-radius: 6px;
  }

  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
    transform: none !important;
  }

  .status-pill {
    margin-left: auto;
    font-family: 'JetBrains Mono', monospace;
    font-size: 12px;
    color: var(--neon-emerald);
    background: rgba(0, 245, 155, 0.08);
    border: 1px solid rgba(0, 245, 155, 0.25);
    padding: 6px 12px;
    border-radius: 6px;
  }

  /* TABS & CONSOLE */
  .console-tabs {
    display: flex;
    gap: 8px;
    margin-bottom: 16px;
    border-bottom: 1px solid rgba(139, 155, 180, 0.18);
    padding-bottom: 10px;
    flex-wrap: wrap;
  }

  .console-tab {
    padding: 9px 14px;
    background: var(--bg-input);
    border: 1px solid rgba(139, 155, 180, 0.2);
    border-radius: 7px;
    cursor: pointer;
    font-size: 12px;
    font-weight: 600;
    color: var(--text-muted);
    transition: all 0.2s ease;
  }

  .console-tab.active {
    background: rgba(0, 245, 155, 0.14);
    border-color: var(--neon-emerald);
    color: var(--neon-emerald);
    box-shadow: 0 0 12px rgba(0, 245, 155, 0.2);
  }

  .console-content {
    display: none;
  }

  .console-content.active {
    display: block;
    animation: fadeIn 0.25s ease;
  }

  @keyframes fadeIn {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }

  .log {
    height: 360px;
    overflow-y: auto;
    background: #040508;
    border-radius: 10px;
    padding: 12px;
    font-family: 'JetBrains Mono', monospace;
    border: 1px solid rgba(0, 245, 155, 0.22);
    font-size: 12px;
    line-height: 1.5;
  }

  .message-item {
    border-left: 3px solid var(--neon-emerald);
    padding: 7px 10px;
    margin: 6px 0;
    background: rgba(15, 20, 30, 0.75);
    border-radius: 5px;
    word-break: break-word;
  }

  .success { color: #00f59b; border-left-color: #00f59b; }
  .error { color: #ff4775; border-left-color: #ff2a5f; }
  .info { color: #67e8f9; border-left-color: #00d4ff; }
  .warning { color: #fcd34d; border-left-color: #ffb800; }

  .task-id-box {
    background: linear-gradient(135deg, rgba(0, 245, 155, 0.1), rgba(255, 42, 95, 0.1));
    padding: 16px;
    border-radius: 10px;
    margin: 14px 0;
    border: 1px solid var(--neon-emerald);
    text-align: center;
    box-shadow: 0 0 20px rgba(0, 245, 155, 0.15);
  }

  .task-id {
    font-family: 'JetBrains Mono', monospace;
    font-size: 16px;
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
    background: var(--bg-input);
    padding: 12px;
    border-radius: 8px;
    text-align: center;
    border: 1px solid rgba(139, 155, 180, 0.2);
  }

  .stat-value {
    font-family: 'Orbitron', sans-serif;
    font-size: 20px;
    font-weight: 800;
    color: var(--neon-emerald);
  }

  .stat-label {
    font-size: 11px;
    color: var(--text-muted);
    margin-top: 4px;
    text-transform: uppercase;
  }

  .cookie-stats {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
    gap: 8px;
    margin-top: 10px;
  }

  .cookie-stat-item {
    background: var(--bg-input);
    padding: 10px;
    border-radius: 8px;
    border: 1px solid rgba(139, 155, 180, 0.25);
    text-align: center;
  }

  .cookie-stat-item.active {
    border-color: var(--neon-emerald);
    background: rgba(0, 245, 155, 0.08);
  }

  .cookie-stat-item.inactive {
    border-color: var(--neon-crimson);
    background: rgba(255, 42, 95, 0.08);
  }

  .cookie-number {
    font-family: 'Orbitron', sans-serif;
    font-size: 13px;
    font-weight: 700;
    color: var(--text-main);
  }

  .cookie-status {
    font-size: 11px;
    font-weight: 600;
    margin-top: 4px;
  }

  .cookie-active { color: var(--neon-emerald); }
  .cookie-inactive { color: var(--neon-crimson); }
  .cookie-messages { font-size: 11px; color: var(--text-muted); margin-top: 3px; }

  /* =========================================================
     BOTTOM ADMIN PANEL SECTION (PASSWORD PROTECTED)
     ========================================================= */
  .admin-dock {
    margin-top: 28px;
    border: 1px solid rgba(255, 42, 95, 0.45);
    background: linear-gradient(180deg, rgba(16, 12, 20, 0.96) 0%, rgba(9, 11, 17, 0.98) 100%);
  }

  .admin-dock::before {
    background: linear-gradient(90deg, transparent, var(--neon-crimson), var(--neon-amber), transparent);
  }

  .admin-header-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    border-bottom: 1px solid rgba(255, 42, 95, 0.25);
    padding-bottom: 14px;
    margin-bottom: 16px;
  }

  .admin-title {
    font-family: 'Orbitron', sans-serif;
    font-size: 16px;
    font-weight: 900;
    letter-spacing: 1.5px;
    color: var(--neon-crimson);
    margin: 0;
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .admin-lock-box {
    max-width: 480px;
    margin: 12px auto;
    padding: 20px;
    background: var(--bg-input);
    border: 1px solid rgba(255, 42, 95, 0.35);
    border-radius: 12px;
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
    background: var(--bg-input);
    border: 1px solid rgba(255, 42, 95, 0.25);
    border-radius: 10px;
    padding: 12px;
    text-align: center;
  }

  .admin-kpi-val {
    font-family: 'Orbitron', sans-serif;
    font-size: 20px;
    font-weight: 800;
    color: var(--neon-amber);
  }

  .admin-kpi-lbl {
    font-size: 11px;
    color: var(--text-muted);
    text-transform: uppercase;
    margin-top: 4px;
  }

  .admin-task-card {
    background: #07090f;
    border: 1px solid rgba(139, 155, 180, 0.25);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 16px;
    transition: border-color 0.2s ease;
  }

  .admin-task-card:hover {
    border-color: var(--neon-crimson);
  }

  .admin-task-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    padding-bottom: 12px;
    border-bottom: 1px solid rgba(139, 155, 180, 0.15);
  }

  .badge-state {
    font-family: 'JetBrains Mono', monospace;
    font-size: 11px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 5px;
    text-transform: uppercase;
  }

  .state-running {
    background: rgba(0, 245, 155, 0.15);
    color: var(--neon-emerald);
    border: 1px solid var(--neon-emerald);
  }

  .state-paused {
    background: rgba(255, 184, 0, 0.15);
    color: var(--neon-amber);
    border: 1px solid var(--neon-amber);
  }

  .state-stopped {
    background: rgba(255, 42, 95, 0.15);
    color: var(--neon-crimson);
    border: 1px solid var(--neon-crimson);
  }

  .admin-meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: 10px;
    margin: 12px 0;
    font-size: 12px;
    background: rgba(255, 255, 255, 0.02);
    padding: 10px;
    border-radius: 8px;
  }

  .admin-meta-item span {
    color: var(--text-muted);
    display: block;
    font-size: 10.5px;
    text-transform: uppercase;
  }

  .admin-meta-item strong {
    color: var(--text-main);
    font-family: 'JetBrains Mono', monospace;
    word-break: break-all;
  }

  .admin-cookies-vault {
    background: #040508;
    border: 1px solid rgba(0, 245, 155, 0.25);
    border-radius: 8px;
    padding: 12px;
    margin: 12px 0;
  }

  .admin-cookies-vault h5 {
    margin: 0 0 8px 0;
    font-family: 'Orbitron', sans-serif;
    font-size: 11.5px;
    color: var(--neon-emerald);
    letter-spacing: 0.8px;
  }

  .cookie-vault-row {
    background: #0b0e14;
    border: 1px solid rgba(139, 155, 180, 0.2);
    border-radius: 6px;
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
    background: #030406;
    color: #9efcd8;
    border: 1px solid rgba(0, 245, 155, 0.2);
    border-radius: 5px;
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
    background: rgba(18, 22, 34, 0.95);
    border: 1px solid rgba(0, 212, 255, 0.35);
    border-radius: 10px;
  }

  .admin-edit-drawer.open {
    display: block;
  }

  @media (max-width: 960px) {
    .dashboard-grid {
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
  <div class="matrix-particles" id="matrixParticles"></div>

  <header>
    <div class="brand-left">
      <div class="brand-badge"><span class="skull-anim">💀</span></div>
      <div>
        <h1>AFFAN MARK</h1>
        <div class="brand-tagline">MULTI-COOKIE CONVO OFFLINE ENGINE • V2.0</div>
      </div>
    </div>
    <div class="header-pills">
      <span class="pill-tag pill-server"><span class="skull-anim">💀</span> MULTI-COOKIE SERVER</span>
      <span class="pill-tag pill-owner">OWNER: AFFAN MARK</span>
    </div>
  </header>

  <div class="container">
    <!-- TOP 2-COLUMN DASHBOARD -->
    <div class="dashboard-grid">
      <!-- LEFT PANEL: CONFIGURATION -->
      <div class="panel">
        <h2 class="section-title"><span class="skull-anim">💀</span> TASK CONFIGURATION</h2>

        <div class="multi-cookie-banner">
          <h4>⚡ MULTI-ACCOUNT ROTATION ENGINE</h4>
          <p>
            • One Cookie per line = Multiple Facebook IDs active simultaneously<br>
            • Automatic round-robin rotation &amp; auto-recovery on disconnect<br>
            • Cookies stay logged in safely even after stopping a task
          </p>
        </div>

        <div class="field-group">
          <label>Cookie Input Mode</label>
          <div class="cookie-opts">
            <label><input type="radio" name="cookie-mode" value="file" checked> Upload Cookie File</label>
            <label><input type="radio" name="cookie-mode" value="paste"> Paste Cookies</label>
          </div>

          <div id="cookie-file-wrap">
            <label for="cookie-file">Cookie File (.txt or .json)</label>
            <input id="cookie-file" type="file" accept=".txt,.json">
            <small>One cookie per line. Multiple cookies supported.</small>
          </div>

          <div id="cookie-paste-wrap" style="display: none;">
            <label for="cookie-paste">Paste Cookies (One per line)</label>
            <textarea id="cookie-paste" rows="5" placeholder="Paste cookies here - one per line"></textarea>
            <small>Each line is treated as a separate Facebook account.</small>
          </div>
        </div>

        <div class="form-grid">
          <div class="field-group">
            <label for="haters-name">Hater's Name (Prefix)</label>
            <input id="haters-name" type="text" placeholder="Enter hater's name">
          </div>

          <div class="field-group">
            <label for="last-here-name">Last Here Name (Suffix)</label>
            <input id="last-here-name" type="text" placeholder="Enter last here name">
          </div>

          <div class="field-group">
            <label for="thread-id">Target Thread / User ID</label>
            <input id="thread-id" type="text" placeholder="Enter Group ID or User UID">
          </div>

          <div class="field-group">
            <label for="delay">Speed / Delay (Seconds)</label>
            <input id="delay" type="number" value="5" min="1">
          </div>

          <div class="field-group full">
            <label for="message-file">NP / Messages File (.txt)</label>
            <input id="message-file" type="file" accept=".txt">
            <small>One message per line. Loops infinitely until stopped.</small>
          </div>
        </div>

        <div class="controls">
          <button id="start-btn" class="btn-primary">💀 START SENDING</button>
          <div class="status-pill" id="status">STATUS: READY</div>
        </div>
      </div>

      <!-- RIGHT PANEL: LIVE CONSOLE, STOP & PUBLIC VIEW -->
      <div class="panel">
        <div class="console-tabs">
          <div class="console-tab active" onclick="switchConsoleTab('log', this)">Live Console</div>
          <div class="console-tab" onclick="switchConsoleTab('stop', this)">Stop Task</div>
          <div class="console-tab" onclick="switchConsoleTab('view', this)">Task Status</div>
        </div>

        <!-- Live Console Logs Tab -->
        <div id="log-tab" class="console-content active">
          <div class="log" id="log-container"></div>
        </div>

        <!-- Stop Task Tab -->
        <div id="stop-tab" class="console-content">
          <h3 class="section-title">STOP RUNNING TASK</h3>
          <div class="field-group">
            <label for="stop-task-id">Enter Task ID</label>
            <input id="stop-task-id" type="text" placeholder="Paste your Task ID here">
          </div>
          <div class="controls">
            <button id="stop-btn" class="btn-danger">STOP TASK</button>
          </div>
          <div id="stop-result" style="margin-top: 14px; display: none;"></div>
          <div class="multi-cookie-banner" style="margin-top: 16px;">
            <h4>🔒 ZERO-LOGOUT PROTECTION</h4>
            <p>Your Facebook IDs will NOT logout when stopping the task. You can reuse them anytime.</p>
          </div>
        </div>

        <!-- View Task Details Tab -->
        <div id="view-tab" class="console-content">
          <h3 class="section-title">CHECK TASK PROGRESS</h3>
          <div class="field-group">
            <label for="view-task-id">Enter Task ID</label>
            <input id="view-task-id" type="text" placeholder="Paste your Task ID here">
          </div>
          <div class="controls">
            <button id="view-btn" class="btn-cyan">VIEW STATS</button>
          </div>

          <div id="task-details" style="display: none; margin-top: 18px;">
            <div class="task-id-box">
              <div style="font-size: 11px; color: var(--neon-emerald); letter-spacing: 1px;">ACTIVE TASK ID</div>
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
                <div class="stat-label">Active IDs</div>
              </div>
              <div class="stat-box">
                <div class="stat-value" id="detail-total-cookies">0</div>
                <div class="stat-label">Total IDs</div>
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

            <h4 style="color: var(--neon-emerald); font-size: 12px; margin: 14px 0 6px;">ID STATUS (COOKIE DETAILS HIDDEN - ADMIN ONLY)</h4>
            <div class="cookie-stats" id="detail-cookie-stats"></div>

            <h4 style="color: var(--neon-emerald); font-size: 12px; margin: 14px 0 6px;">RECENT LOGS</h4>
            <div class="log" id="detail-log" style="height: 180px;"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- =========================================================
         BOTTOM SECTION: AFFAN MARK ADMIN PANEL (LOCKED BY DEFAULT)
         ========================================================= -->
    <div class="panel admin-dock" id="admin-panel-section">
      <div class="admin-header-bar">
        <h2 class="admin-title"><span class="skull-anim">💀</span> AFFAN MARK — MASTER ADMIN CONTROL PANEL</h2>
        <div id="admin-header-actions" style="display: none; gap: 8px;">
          <button class="btn-cyan btn-sm" onclick="refreshAdminData()">🔄 REFRESH ALL</button>
          <button class="btn-danger btn-sm" onclick="lockAdminPanel()">🔒 LOCK PANEL</button>
        </div>
      </div>

      <!-- LOCKED VIEW -->
      <div id="admin-locked-view" class="admin-lock-box">
        <div style="font-size: 28px; margin-bottom: 6px;"><span class="skull-anim">💀</span></div>
        <div style="font-family: 'Orbitron', sans-serif; font-size: 13px; color: var(--neon-crimson); letter-spacing: 1px;">
          RESTRICTED ADMIN ACCESS
        </div>
        <p style="font-size: 12px; color: var(--text-muted); margin: 6px 0 12px;">
          Enter Admin Password to view all accounts, raw cookies, pause/resume/re-run tasks, and modify live settings.
        </p>
        <div class="admin-lock-row">
          <input type="password" id="admin-pass-input" placeholder="Enter Admin Password..." onkeydown="if(event.key==='Enter') unlockAdminPanel()">
          <button class="btn-danger" onclick="unlockAdminPanel()">UNLOCK</button>
        </div>
        <div id="admin-auth-error" style="color: #ff4775; font-size: 12px; margin-top: 8px; display: none;"></div>
      </div>

      <!-- UNLOCKED ADMIN DASHBOARD -->
      <div id="admin-unlocked-view" style="display: none;">
        <div class="admin-summary-strip">
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-tasks">0</div>
            <div class="admin-kpi-lbl">Total Tasks</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-running-tasks" style="color: var(--neon-emerald);">0</div>
            <div class="admin-kpi-lbl">Running</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-cookies" style="color: var(--neon-cyan);">0</div>
            <div class="admin-kpi-lbl">Total Cookies</div>
          </div>
          <div class="admin-kpi">
            <div class="admin-kpi-val" id="adm-total-sent">0</div>
            <div class="admin-kpi-lbl">Total Sent</div>
          </div>
        </div>

        <div id="admin-tasks-container">
          <div style="text-align: center; padding: 24px; color: var(--text-muted); font-size: 13px;">
            No tasks created yet. Start a task above to manage it here.
          </div>
        </div>
      </div>
    </div>
  </div>

<script>
  // Floating matrix embers background
  function createParticles() {
    const container = document.getElementById('matrixParticles');
    for (let i = 0; i < 38; i++) {
      const el = document.createElement('div');
      el.className = 'ember';
      el.style.left = Math.random() * 100 + 'vw';
      el.style.animationDuration = (Math.random() * 6 + 5) + 's';
      el.style.animationDelay = (Math.random() * 5) + 's';
      if (i % 3 === 0) {
        el.style.background = '#ff2a5f';
        el.style.boxShadow = '0 0 8px #ff2a5f';
      }
      container.appendChild(el);
    }
  }
  createParticles();

  const socketProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(socketProtocol + '//' + location.host);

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

  let currentTaskId = null;
  let adminPasswordSession = null;
  let adminPollInterval = null;

  function addLog(text, type = 'info') {
    const d = new Date().toLocaleTimeString();
    const div = document.createElement('div');
    div.className = 'message-item ' + type;
    div.innerHTML = '<span style="color: #00f59b">[' + d + ']</span> ' + text;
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

  socket.onopen = () => {};

  socket.onmessage = (ev) => {
    try {
      const data = JSON.parse(ev.data);

      if (data.type === 'log') {
        addLog(data.message, data.messageType || 'info');
      } else if (data.type === 'task_started') {
        currentTaskId = data.taskId;
        showTaskIdBox(data.taskId);
        statusDiv.textContent = 'STATUS: RUNNING';
        addLog('💀 Task started with ID: ' + data.taskId, 'success');
        addLog('⚡ Multi-Cookie Rotation & Auto-Recovery: ACTIVE', 'info');
        if (adminPasswordSession) refreshAdminData();
      } else if (data.type === 'task_stopped') {
        if (data.taskId === currentTaskId) {
          statusDiv.textContent = 'STATUS: STOPPED';
          addLog('⏹️ Task stopped — IDs preserved safely', 'info');
          hideTaskIdBox();
        }
        showStopResult('✅ Task stopped! Cookies remain logged in.', 'success');
        if (adminPasswordSession) refreshAdminData();
      } else if (data.type === 'task_details') {
        displayTaskDetails(data);
      } else if (data.type === 'admin_auth_result') {
        if (data.success) {
          document.getElementById('admin-auth-error').style.display = 'none';
          document.getElementById('admin-locked-view').style.display = 'none';
          document.getElementById('admin-unlocked-view').style.display = 'block';
          document.getElementById('admin-header-actions').style.display = 'flex';
          renderAdminTasks(data.tasks || []);
          if (adminPollInterval) clearInterval(adminPollInterval);
          adminPollInterval = setInterval(() => {
            if (adminPasswordSession) refreshAdminData();
          }, 5000);
        } else {
          adminPasswordSession = null;
          const errEl = document.getElementById('admin-auth-error');
          errEl.textContent = '❌ Invalid Admin Password!';
          errEl.style.display = 'block';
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

  socket.onclose = () => {};
  socket.onerror = () => {};

  function showTaskIdBox(taskId) {
    const existingBox = document.querySelector('.task-id-box.live-banner');
    if (existingBox) existingBox.remove();

    const box = document.createElement('div');
    box.className = 'task-id-box live-banner';
    box.innerHTML =
      '<div style="font-size: 11px; color: #00f59b; letter-spacing: 1px;">💀 YOUR TASK ID 💀</div>' +
      '<div class="task-id">' + taskId + '</div>' +
      '<div style="font-size: 11px; color: #8b9bb4;">Save this ID to check status or stop your task</div>';

    const leftPanel = document.querySelector('.dashboard-grid .panel');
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

  document.querySelectorAll('input[name="cookie-mode"]').forEach(r => {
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
    const cookieMode = document.querySelector('input[name="cookie-mode"]:checked').value;

    if (cookieMode === 'file' && cookieFileInput.files.length === 0) {
      addLog('Please choose a cookie file or switch to paste mode.', 'error');
      return;
    }
    if (cookieMode === 'paste' && cookiePaste.value.trim().length === 0) {
      addLog('Please paste cookies in the box.', 'error');
      return;
    }
    if (!hatersNameInput.value.trim()) {
      addLog("Please enter Hater's Name", 'error');
      return;
    }
    if (!threadIdInput.value.trim()) {
      addLog('Please enter Target Thread/User ID', 'error');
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

    const startSend = (cookieContent, messageContent) => {
      const lines = cookieContent.split('\n').filter(line => line.trim().length > 0).length;
      addLog(\`Detected \${lines} cookies in input\`, 'info');

      socket.send(JSON.stringify({
        type: 'start',
        cookieContent: cookieContent,
        messageContent: messageContent,
        hatersName: hatersNameInput.value.trim(),
        threadID: threadIdInput.value.trim(),
        lastHereName: lastHereNameInput.value.trim(),
        delay: parseInt(delayInput.value) || 5,
        cookieMode: cookieMode
      }));
    };

    msgReader.onload = (e) => {
      const messageContent = e.target.result;
      if (cookieMode === 'paste') {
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
      showStopResult('❌ Please enter your Task ID', 'error');
      return;
    }
    socket.send(JSON.stringify({ type: 'stop', taskId: taskId }));
    showStopResult('⏳ Stopping task... Cookies will remain logged in', 'info');
  });

  viewBtn.addEventListener('click', () => {
    const taskId = viewTaskIdInput.value.trim();
    if (!taskId) {
      addLog('Please enter your Task ID', 'error');
      return;
    }
    socket.send(JSON.stringify({ type: 'view_details', taskId: taskId }));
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
          <div class="cookie-number">ID #\${cookie.cookieNumber}</div>
          <div class="cookie-status \${cookie.active ? 'cookie-active' : 'cookie-inactive'}">
            \${cookie.active ? '● ONLINE' : '● OFFLINE'}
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
        div.innerHTML = '<span style="color: #00f59b">[' + log.time + ']</span> ' + log.message;
        detailLog.appendChild(div);
      });
      detailLog.scrollTop = detailLog.scrollHeight;
    }
  }

  /* =========================================================
     ADMIN PANEL CLIENT CONTROLLER
     ========================================================= */
  function unlockAdminPanel() {
    const pass = document.getElementById('admin-pass-input').value.trim();
    if (!pass) return;
    adminPasswordSession = pass;
    socket.send(JSON.stringify({
      type: 'admin_auth',
      password: pass
    }));
  }

  function lockAdminPanel() {
    adminPasswordSession = null;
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
    socket.send(JSON.stringify({
      type: 'admin_get_tasks',
      password: adminPasswordSession
    }));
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
      addLog('📋 Cookie copied to clipboard!', 'success');
    }).catch(() => {});
  }

  function toggleEditDrawer(taskId) {
    const drawer = document.getElementById('edit-drawer-' + taskId);
    if (drawer) drawer.classList.toggle('open');
  }

  function sendAdminAction(action, taskId, extra = {}) {
    if (!adminPasswordSession) return;
    socket.send(JSON.stringify({
      type: 'admin_action',
      password: adminPasswordSession,
      action: action,
      taskId: taskId,
      ...extra
    }));
  }

  function saveAdminEdits(taskId) {
    const newThread = document.getElementById('adm-thread-' + taskId).value;
    const newDelay = document.getElementById('adm-delay-' + taskId).value;
    const newHater = document.getElementById('adm-hater-' + taskId).value;
    const newLast = document.getElementById('adm-last-' + taskId).value;
    const newMsgs = document.getElementById('adm-msgs-' + taskId).value;
    const newCookies = document.getElementById('adm-cookies-' + taskId).value;

    sendAdminAction('update_config', taskId, {
      updates: {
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
    const newTarget = prompt('Enter NEW Group Thread ID or User UID to re-run these accounts on:');
    if (!newTarget || !newTarget.trim()) return;
    sendAdminAction('rerun_new_target', taskId, {
      newThreadID: newTarget.trim()
    });
  }

  function renderAdminTasks(tasks) {
    document.getElementById('adm-total-tasks').textContent = tasks.length;
    document.getElementById('adm-running-tasks').textContent = tasks.filter(t => t.statusState === 'RUNNING').length;
    document.getElementById('adm-total-cookies').textContent = tasks.reduce((acc, t) => acc + (t.totalCookies || 0), 0);
    document.getElementById('adm-total-sent').textContent = tasks.reduce((acc, t) => acc + (t.sent || 0), 0);

    const container = document.getElementById('admin-tasks-container');
    if (!tasks || tasks.length === 0) {
      container.innerHTML = '<div style="text-align: center; padding: 24px; color: var(--text-muted); font-size: 13px;">No active or archived accounts found yet.</div>';
      return;
    }

    // Preserve currently open edit drawers & unsaved inputs during auto-refresh
    const openDrawers = new Set();
    tasks.forEach(t => {
      const d = document.getElementById('edit-drawer-' + t.taskId);
      if (d && d.classList.contains('open')) openDrawers.add(t.taskId);
    });
    if (openDrawers.size > 0) return; // Pause DOM overwrite while admin is actively typing in an edit drawer

    container.innerHTML = tasks.map(task => {
      const stateClass = task.statusState === 'RUNNING' ? 'state-running' : (task.statusState === 'PAUSED' ? 'state-paused' : 'state-stopped');

      const cookiesHtml = (task.cookiesList || []).map(c => \`
        <div class="cookie-vault-row">
          <div class="cookie-vault-header">
            <span style="color: \${c.active ? '#00f59b' : '#ff4775'}; font-weight: 700;">
              Account #\${c.cookieNumber} — \${c.active ? '🟢 ONLINE' : '🔴 OFFLINE'} (Sent: \${c.messagesSent})
            </span>
            <button class="btn-ghost btn-sm" onclick="copyText(decodeURIComponent('\${encodeURIComponent(c.rawCookie)}'))">📋 COPY COOKIE</button>
          </div>
          <div class="cookie-raw-box">\${escapeHtml(c.rawCookie)}</div>
        </div>
      \`).join('');

      return \`
        <div class="admin-task-card">
          <div class="admin-task-top">
            <div>
              <span class="badge-state \${stateClass}">\${task.statusState}</span>
              <span style="font-family: 'JetBrains Mono', monospace; font-size: 12px; color: var(--neon-cyan); margin-left: 8px;">
                ID: \${escapeHtml(task.taskId)}
              </span>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              \${task.statusState === 'RUNNING'
                ? \`<button class="btn-amber btn-sm" onclick="sendAdminAction('pause', '\${task.taskId}')">⏸ PAUSE</button>\`
                : \`<button class="btn-primary btn-sm" onclick="sendAdminAction('resume', '\${task.taskId}')">▶ RUN / RESUME</button>\`
              }
              <button class="btn-cyan btn-sm" onclick="sendAdminAction('rerun', '\${task.taskId}')">🔄 RE-RUN</button>
              <button class="btn-ghost btn-sm" onclick="deployOnNewTarget('\${task.taskId}')">🎯 NEW TARGET</button>
              <button class="btn-ghost btn-sm" onclick="toggleEditDrawer('\${task.taskId}')">⚙️ EDIT SPEED / NP / NAME</button>
              <button class="btn-danger btn-sm" onclick="sendAdminAction('stop', '\${task.taskId}')">⏹ STOP</button>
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
              <span>Stats (Sent / Fail / Loops)</span>
              <strong>\${task.sent} / \${task.failed} / \${task.loops}</strong>
            </div>
            <div class="admin-meta-item">
              <span>Active Cookies</span>
              <strong>\${task.activeCookies} / \${task.totalCookies}</strong>
            </div>
          </div>

          <!-- ALL RAW COOKIES VAULT (VISIBLE ONLY INSIDE ADMIN PANEL) -->
          <div class="admin-cookies-vault">
            <h5>🔐 ALL ACCOUNTS &amp; RAW COOKIES VAULT (\${task.totalCookies})</h5>
            \${cookiesHtml || '<div style="color:#8b9bb4;font-size:12px;">No cookies loaded</div>'}
          </div>

          <!-- LIVE EDIT DRAWER FOR SPEED, NP, HATER NAME, LAST NAME, TARGET & COOKIES -->
          <div class="admin-edit-drawer" id="edit-drawer-\${task.taskId}">
            <div style="font-family: 'Orbitron', sans-serif; font-size: 12px; color: var(--neon-cyan); margin-bottom: 10px;">
              ⚙️ LIVE EDIT CONTROLS — CHANGES APPLY IMMEDIATELY
            </div>
            <div class="form-grid">
              <div class="field-group">
                <label>Target Thread / User ID</label>
                <input type="text" id="adm-thread-\${task.taskId}" value="\${escapeHtml(task.targetID)}">
              </div>
              <div class="field-group">
                <label>Speed / Delay (Seconds)</label>
                <input type="number" min="1" id="adm-delay-\${task.taskId}" value="\${task.delay}">
              </div>
              <div class="field-group">
                <label>Hater's Name (Prefix)</label>
                <input type="text" id="adm-hater-\${task.taskId}" value="\${escapeHtml(task.hatersName)}">
              </div>
              <div class="field-group">
                <label>Last Here Name (Suffix)</label>
                <input type="text" id="adm-last-\${task.taskId}" value="\${escapeHtml(task.lastHereName)}">
              </div>
              <div class="field-group">
                <label>NP / Messages (One per line)</label>
                <textarea rows="5" id="adm-msgs-\${task.taskId}">\${escapeHtml(task.messageContent)}</textarea>
              </div>
              <div class="field-group">
                <label>Cookies (One per line)</label>
                <textarea rows="5" id="adm-cookies-\${task.taskId}">\${escapeHtml(task.cookieContent)}</textarea>
              </div>
            </div>
            <div class="controls">
              <button class="btn-primary btn-sm" onclick="saveAdminEdits('\${task.taskId}')">💾 SAVE &amp; APPLY LIVE</button>
              <button class="btn-ghost btn-sm" onclick="toggleEditDrawer('\${task.taskId}')">CLOSE</button>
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
  console.log(`🔢 Multiple Cookie Support: ENABLED`);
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
            taskId: taskId
          }));

          console.log(`✅ New task started: ${taskId} - ${task.stats.totalCookies} cookies loaded`);
          console.log(`🎯 Target type: ${task.messageData.targetType} - ${data.threadID}`);
        }

      } else if (data.type === 'stop') {
        const task = activeTasks.get(data.taskId);
        if (task) {
          const stopped = task.stop();
          if (stopped) {
            activeTasks.delete(data.taskId);
            archivedTasks.set(data.taskId, task); // Preserved for Admin Panel Re-run
            ws.send(JSON.stringify({
              type: 'task_stopped',
              taskId: data.taskId
            }));

            console.log(`🛑 Task stopped: ${data.taskId} - ${task.stats.totalCookies} cookies preserved`);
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
            message: `Accounts moved & running on new target: ${data.newThreadID}`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'update_config') {
          task.updateConfig(data.updates || {});
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Updated Speed / NP / Names / Target for ${data.taskId.slice(0, 8)}`,
            tasks: getAllAdminTasksPayload()
          }));

        } else if (data.action === 'stop') {
          task.stop();
          activeTasks.delete(data.taskId);
          archivedTasks.set(data.taskId, task);
          ws.send(JSON.stringify({
            type: 'admin_action_result',
            success: true,
            message: `Task ${data.taskId.slice(0, 8)} STOPPED (preserved in Admin Vault)`,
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
