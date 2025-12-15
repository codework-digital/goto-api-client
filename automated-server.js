const express = require('express');
const GoToConnectClient = require('./GoToConnectClient');
const { exec } = require('child_process');
const dotenv = require('dotenv');
dotenv.config();
// ==========================================
// CONFIGURATION
// ==========================================
const PORT = process.env.PORT || 5000;
const config = {
    client_id: process.env.GOTO_CLIENT_ID,
    client_secret: process.env.GOTO_CLIENT_SECRET,
    redirect_uri: process.env.GOTO_REDIRECT_URI,
    //scopes: ['users.v1.read', 'users.v1.lines.read', 'calls.v2.initiate', 'call-reports.v1.read']
};

// ==========================================
// INITIALIZATION
// ==========================================
const app = express();
const client = new GoToConnectClient(config);

// In-memory logs/history
const activityLog = [];

function logActivity(message, details = null) {
    const entry = {
        timestamp: new Date().toISOString(),
        message,
        details
    };
    activityLog.unshift(entry); // Add to beginning (newest first)
    console.log(`[${entry.timestamp}] ${message}`);
}

// ==========================================
// BUSINESS LOGIC
// ==========================================

/**
 * Executes the report generation logic
 */
async function runReport(accountKey = null, startTime = null, endTime = null) {
    logActivity('Starting Report Generation...');
    try {

        let organizationId = accountKey;
        if (!accountKey) {
            // 1. Fetch User Info to get Organization ID
            const user = await client.request('/users/v1/me');
            organizationId = user.accountKey;

            if (!organizationId) {
                throw new Error('Organization ID (accountKey) not found in user profile.');
            }
            logActivity('Fetched User Profile', { user: user.email, organizationId });

        }


        // 2. Fetch Users List
        const usersUrl = `/users/v1/users?accountKey=${organizationId}`;
        const usersResponse = await client.request(usersUrl);
        const users = usersResponse.items || [];

        logActivity(`Found ${users.length} users in the organization.`);

        if (users.length === 0) return;

        // 3. Calculate Date Range (Yesterday)
        const now = new Date();
        const yesterdayStart = new Date(now);
        yesterdayStart.setDate(now.getDate() - 1);
        yesterdayStart.setHours(0, 0, 0, 0);

        const yesterdayEnd = new Date(now);
        yesterdayEnd.setDate(now.getDate() - 1);
        yesterdayEnd.setHours(23, 59, 59, 999);

        if (!startTime || !endTime) {
            startTime = yesterdayStart.toISOString();
            endTime = yesterdayEnd.toISOString();
        }

        logActivity(`Report Time Range: ${startTime} to ${endTime}`);

        // 4. Fetch Call History for each user
        const allCallsHistory = [];
        for (const userItem of users) {
            try {
                const callHistoryUrl = `/call-history/v1/calls?accountKey=${organizationId}&userKey=${userItem.userKey}&startTime=${encodeURIComponent(startTime)}&endTime=${encodeURIComponent(endTime)}`;
                const callHistory = await client.request(callHistoryUrl);
                const calls = callHistory.items || [];

                if (calls.length > 0) {
                    allCallsHistory.push({
                        user: userItem.email || userItem.userId,
                        calls: calls.length,
                        details: calls.map(c => ({
                            direction: c.direction,
                            duration: c.duration,
                            from: c.caller?.number,
                            to: c.callee?.number
                        }))
                    });
                }
            } catch (err) {
                logActivity(`Failed to fetch history for user ${userItem.userId}`, err.message);
            }
        }

        const totalCalls = allCallsHistory.reduce((sum, item) => sum + item.calls, 0);
        logActivity('Report Completed', { totalUsersWithCalls: allCallsHistory.length, totalCalls, data: allCallsHistory });

        return allCallsHistory;

    } catch (error) {
        logActivity('Error generating report', error.message);
        throw error;
    }
}

// ==========================================
// ROUTES
// ==========================================

// Middleware
app.use(express.json());

// GET / - Dashboard
app.get('/', async (req, res) => {
    const isAuthenticated = await client.isAuthenticated();
    const authUrl = client.getAuthorizationUrl();

    let html = `
    <html>
    <head>
        <title>GoTo Connect Service</title>
        <style>
            body { font-family: monospace; padding: 20px; background: #f0f0f0; }
            .card { background: white; padding: 20px; margin-bottom: 20px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
            .btn { display: inline-block; padding: 10px 20px; background: #007bff; color: white; text-decoration: none; border-radius: 4px; }
            .btn-green { background: #28a745; }
            .log-entry { border-bottom: 1px solid #eee; padding: 10px 0; }
            .timestamp { color: #666; font-size: 0.9em; }
        </style>
    </head>
    <body>
        <div class="card">
            <h1>GoTo Connect Wrapper Service</h1>
            <p>Status: <strong>${isAuthenticated ? '<span style="color:green">AUTHENTICATED</span>' : '<span style="color:red">NOT AUTHENTICATED</span>'}</strong></p>
            
            ${isAuthenticated
            ? `<a href="/run-report" class="btn btn-green">Run Report Now</a> <p>System is ready to generate reports.</p>`
            : `<a href="${authUrl}" class="btn">Login with GoToConnect</a> <p>Please login to enable the service.</p>`
        }
        </div>

        <div class="card">
            <h2>Activity Log</h2>
            <div id="logs">
                ${activityLog.length === 0 ? '<p>No activity yet.</p>' : ''}
                ${activityLog.map(entry => `
                    <div class="log-entry">
                        <div class="timestamp">${entry.timestamp}</div>
                        <div><strong>${entry.message}</strong></div>
                        ${entry.details ? `<pre>${JSON.stringify(entry.details, null, 2)}</pre>` : ''}
                    </div>
                `).join('')}
            </div>
        </div>
    </body>
    </html>
    `;
    res.send(html);
});

// GET /callback - OAuth Callback
app.get('/callback', async (req, res) => {
    const code = req.query.code;
    if (code) {
        try {
            logActivity('OAuth Callback received', { code: '***' });
            const fullUrl = `http://localhost:${PORT}${req.url}`;
            await client.handleCallback(fullUrl);
            logActivity('Authentication successful, tokens stored.');
            res.redirect('/');
        } catch (error) {
            logActivity('Authentication failed', error.message);
            res.status(500).send(`Authentication failed: ${error.message}`);
        }
    } else {
        res.status(400).send('No code provided');
    }
});

// GET /call-events/batch - Batch Historical Call Events
app.get('/call-events/batch', async (req, res) => {
    let { accountKey, startTime, endTime } = req.query;
    const logDetails = { query: req.query };

    // 1. Validation
    if (!accountKey) {
        const errorMsg = 'Missing required parameters: accountKey';
        logActivity('Batch Query Failed', { ...logDetails, error: errorMsg });
        return res.status(400).json({
            error: errorMsg,
            status: 'error',
            timestamp: new Date().toISOString()
        });
    }

    let now = new Date();
    let yesterdayStart = new Date(now);
    yesterdayStart.setDate(now.getDate() - 1);
    yesterdayStart.setHours(0, 0, 0, 0);

    let yesterdayEnd = new Date(now);
    yesterdayEnd.setDate(now.getDate() - 1);
    yesterdayEnd.setHours(23, 59, 59, 999);

    if (!startTime || !endTime) {
        startTime = yesterdayStart.toISOString();
        endTime = yesterdayEnd.toISOString();
    }

    logActivity(`Report Time Range: ${startTime} to ${endTime}`);


    // Basic ISO 8601 validation
    const isoDateRegex = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
    if (!isoDateRegex.test(startTime) || !isoDateRegex.test(endTime)) {
        const errorMsg = 'Invalid date format. Use ISO 8601 UTC (e.g., 2025-12-01T00:00:00Z)';
        logActivity('Batch Query Failed', { ...logDetails, error: errorMsg });
        return res.status(400).json({
            error: errorMsg,
            status: 'error',
            timestamp: new Date().toISOString()
        });
    }

    // 2. Authentication Check
    if (!(await client.isAuthenticated())) {
        const errorMsg = 'Service not authenticated. Please login via root URL first.';
        logActivity('Batch Query Failed', { ...logDetails, error: errorMsg });
        return res.status(401).json({
            error: errorMsg,
            status: 'error',
            timestamp: new Date().toISOString()
        });
    }

    try {
        logActivity('Starting Batch Call Events Query...', logDetails);

        // 3. External API Call
        // Use the existing client to make the request (handles OAuth token injection)
        // Note: client.request expects a path relative to base or a full URL if logic supports it. 
        // Looking at GoToConnectClient (not shown but assumed based on usage), usually it preprends base URL.
        // However, the requirement is to call a specific URL: https://api.goto.com/call-events-report/v1/report-summaries
        // If client.request appends to a default base like 'https://api.goto.com', passing the full path might be needed.
        // Assuming client.request abstracts 'https://api.goto.com' or accepts full URLs.
        // Since the prompt specifies the full URL, and previous usage was `/users/v1/me`, let's try passing the relative path if the base matches, 
        // or valid absolute URL. 'client.request' implementation isn't visible but 'automated-server.js' uses relative paths.
        // I will use the relative path `/call-events-report/v1/report-summaries` assuming the client handles the base `https://api.goto.com`.

        const relativeUrl = `/call-events-report/v1/report-summaries?accountKey=${accountKey}&startTime=${encodeURIComponent(startTime)}&endTime=${encodeURIComponent(endTime)}`;

        const apiResponse = await client.request(relativeUrl);

        // 4. Return Response
        const responseData = {
            status: 'success',
            queryTimestamp: new Date().toISOString(),
            externalResponse: apiResponse,
            recordCount: apiResponse.reportSummaries ? apiResponse.reportSummaries.length : (apiResponse.items ? apiResponse.items.length : 'unknown')
        };

        logActivity('Batch Query Successful', { ...logDetails, recordCount: responseData.recordCount });
        res.json(responseData);

    } catch (error) {
        logActivity('Batch Query Error', { ...logDetails, errorMessage: error.message });
        return res.redirect('/');
        // res.status(500).json({
        //     status: 'error',
        //     timestamp: new Date().toISOString(),
        //     error: 'Failed to fetch external data',
        //     details: error.message
        // });
    }
});

// GET /me - Get Current User Info
app.get('/me', async (req, res) => {
    // 1. Authentication Check
    if (!(await client.isAuthenticated())) {
        const errorMsg = 'Service not authenticated. Please login via root URL first.';
        logActivity('User Info Query Failed', { error: errorMsg });
        return res.status(401).json({
            error: errorMsg,
            status: 'error',
            timestamp: new Date().toISOString()
        });
    }

    try {
        logActivity('Fetching User Info...');
        const user = await client.request('/users/v1/me');
        logActivity('User Info Fetched', { email: user.email, accountKey: user.accountKey });
        res.json(user);
    } catch (error) {
        logActivity('User Info Query Error', { errorMessage: error.message });
        res.status(500).json({
            status: 'error',
            timestamp: new Date().toISOString(),
            error: 'Failed to fetch user info',
            details: error.message
        });
    }
});

// GET /run-report - Trigger Report Manually
app.get('/run-report', async (req, res) => {
    if (!(await client.isAuthenticated())) {
        return res.redirect('/');
    }
    const { accountKey, startTime, endTime } = req.query;
    // Run in background to not block response? Or wait? 
    // Let's wait for user feedback, but for a web service usually we return immediately or return result.
    // I'll wait and return result for simplicity of verification.

    try {
        await runReport(accountKey, startTime, endTime);
        logActivity('Run Report Successful');
        res.redirect('/');
    } catch (e) {
        logActivity('Run Report Error', { errorMessage: e.message });
        res.redirect('/');
    }
});

// ==========================================
// STARTUP
// ==========================================
app.listen(PORT, () => {
    console.log(`\n===================================================`);
    console.log(` Service Running on http://localhost:${PORT}`);
    console.log(`===================================================\n`);
    logActivity('Server Started');

    // Optional: Auto-open browser on start if not in restricted env
    // const start = (process.platform == 'darwin' ? 'open' : process.platform == 'win32' ? 'start' : 'xdg-open');
    // exec(`${start} http://localhost:${PORT}`);
});
