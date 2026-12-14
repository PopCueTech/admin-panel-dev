// ═════════════════════════════════════════════════════════
// AUTHENTICATION
// login, logout, session restore, env switching
// Depends on globals defined in app.js:
//   API_BASE_URL, TOKEN_KEY, REFRESH_TOKEN_KEY, USER_KEY,
//   TENANT_ID_KEY, ENV_KEY, API_URL_PROD, API_URL_DEV,
//   currentToken, currentUser
// ═════════════════════════════════════════════════════════

// Admin sign-in is two steps: password, then a code from the authenticator app
// (Google Authenticator). The first time, the admin scans a QR code instead and
// gets backup codes. The challenge token only lives in memory, never localStorage.
let _authChallenge = null;
let _authUseBackup = false;
let _pendingSignIn = null;   // tokens held while the backup codes are on screen
let _shownBackupCodes = [];

function _showAuthStep(id) {
    ['authStepPassword', 'authStepCode', 'authStepSetup', 'authStepBackup'].forEach(step => {
        const el = document.getElementById(step);
        if (el) el.style.display = step === id ? '' : 'none';
    });
    const env = document.getElementById('authEnvToggle');
    if (env) env.style.display = id === 'authStepPassword' ? '' : 'none';
}

async function _authError(response, fallback) {
    try {
        const body = await response.json();
        if (typeof body.detail === 'string') return body.detail;
    } catch (e) { /* not JSON */ }
    return fallback;
}

function _setBusy(buttonId, busy, label) {
    const btn = document.getElementById(buttonId);
    if (!btn) return;
    if (busy) {
        btn.dataset.label = btn.textContent;
        btn.textContent = label || 'Please wait…';
        btn.disabled = true;
    } else {
        btn.textContent = btn.dataset.label || btn.textContent;
        btn.disabled = false;
    }
}

async function login() {
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;

    if (!email || !password) {
        showToast('Please enter email and password', 'error');
        return;
    }

    _setBusy('loginBtn', true, 'Signing in…');
    try {
        const response = await fetch(`${API_BASE_URL}/api/v1/admin/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });
        if (!response.ok) {
            throw new Error(await _authError(response, 'Invalid credentials'));
        }
        const data = await response.json();
        document.getElementById('authPassword').value = '';

        // 2FA switched off on the server: the password alone signs in.
        if (data.access_token) {
            _completeSignIn(data);
            return;
        }
        _authChallenge = data.challenge_token;

        if (data.enrollment_required) {
            await _startTwoFactorSetup();
        } else {
            _authUseBackup = false;
            _applyCodeMode();
            _showAuthStep('authStepCode');
            document.getElementById('authCode').focus();
        }
    } catch (error) {
        showToast(`Login failed: ${error.message}`, 'error');
    } finally {
        _setBusy('loginBtn', false);
    }
}

async function _startTwoFactorSetup() {
    const response = await fetch(`${API_BASE_URL}/api/v1/admin/auth/2fa/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge_token: _authChallenge })
    });
    if (!response.ok) {
        throw new Error(await _authError(response, 'Could not start two-step setup'));
    }
    const data = await response.json();
    document.getElementById('authSetupSecret').textContent = data.secret.replace(/(.{4})/g, '$1 ').trim();
    document.getElementById('authSetupCode').value = '';
    _showAuthStep('authStepSetup');
    const canvas = document.getElementById('authSetupQr');
    if (window.QRCode && canvas) {
        QRCode.toCanvas(canvas, data.otpauth_uri, { width: 200, margin: 1 }, err => {
            if (err) console.error('QR render failed', err);
        });
    }
    document.getElementById('authSetupCode').focus();
}

function _applyCodeMode() {
    const input = document.getElementById('authCode');
    input.value = '';
    if (_authUseBackup) {
        document.getElementById('authCodeLabel').textContent = 'Backup code';
        document.getElementById('authCodeHelp').textContent = 'Enter one of the backup codes you saved when you set up two-step verification. Each works once.';
        document.getElementById('authBackupToggle').textContent = 'Use the authenticator app instead';
        input.setAttribute('inputmode', 'text');
        input.setAttribute('maxlength', '11');
        input.setAttribute('placeholder', 'abcde-fghij');
    } else {
        document.getElementById('authCodeLabel').textContent = 'Authentication code';
        document.getElementById('authCodeHelp').textContent = 'Enter the 6-digit code from Google Authenticator.';
        document.getElementById('authBackupToggle').textContent = 'Use a backup code instead';
        input.setAttribute('inputmode', 'numeric');
        input.setAttribute('maxlength', '6');
        input.setAttribute('placeholder', '123456');
    }
}

function toggleBackupCodeEntry() {
    _authUseBackup = !_authUseBackup;
    _applyCodeMode();
    document.getElementById('authCode').focus();
}

function restartLogin() {
    _authChallenge = null;
    _pendingSignIn = null;
    _shownBackupCodes = [];
    _showAuthStep('authStepPassword');
}

async function submitTwoFactorCode() {
    const value = document.getElementById('authCode').value.trim();
    if (!value) return;
    const payload = { challenge_token: _authChallenge };
    if (_authUseBackup) payload.backup_code = value; else payload.code = value;

    _setBusy('authCodeBtn', true, 'Checking…');
    try {
        const response = await fetch(`${API_BASE_URL}/api/v1/admin/auth/2fa/verify`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (response.status === 401) {
            showToast(await _authError(response, 'Sign-in expired. Enter your password again.'), 'error');
            restartLogin();
            return;
        }
        if (!response.ok) {
            throw new Error(await _authError(response, 'That code didn\'t match'));
        }
        const data = await response.json();
        if (_authUseBackup) {
            const left = data.user && data.user.backup_codes_remaining;
            showToast(`Backup code used. ${left} left — make new ones from Admins → My backup codes.`, 'info');
        }
        _completeSignIn(data);
    } catch (error) {
        showToast(error.message, 'error');
        document.getElementById('authCode').select();
    } finally {
        _setBusy('authCodeBtn', false);
    }
}

async function submitTwoFactorSetup() {
    const code = document.getElementById('authSetupCode').value.trim();
    if (!code) return;
    _setBusy('authSetupBtn', true, 'Checking…');
    try {
        const response = await fetch(`${API_BASE_URL}/api/v1/admin/auth/2fa/enable`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ challenge_token: _authChallenge, code })
        });
        if (response.status === 401) {
            showToast(await _authError(response, 'Sign-in expired. Enter your password again.'), 'error');
            restartLogin();
            return;
        }
        if (!response.ok) {
            throw new Error(await _authError(response, 'That code didn\'t match'));
        }
        const data = await response.json();
        _pendingSignIn = data;
        _showBackupCodeList(data.backup_codes || []);
    } catch (error) {
        showToast(error.message, 'error');
        document.getElementById('authSetupCode').select();
    } finally {
        _setBusy('authSetupBtn', false);
    }
}

function _showBackupCodeList(codes) {
    _shownBackupCodes = codes;
    const list = document.getElementById('authBackupCodes');
    list.innerHTML = codes.map(c => `<li><code>${c}</code></li>`).join('');
    document.getElementById('authBackupSaved').checked = false;
    document.getElementById('authBackupContinue').disabled = true;
    _showAuthStep('authStepBackup');
}

function _backupCodesText() {
    return `PopCue admin backup codes (${currentUser?.email || _pendingSignIn?.user?.email || ''})\n` +
        `Each code signs you in once.\n\n` + _shownBackupCodes.join('\n') + '\n';
}

function copyBackupCodes() {
    navigator.clipboard.writeText(_backupCodesText())
        .then(() => showToast('Backup codes copied', 'success'))
        .catch(() => showToast('Copy failed — select and copy them by hand', 'error'));
}

function downloadBackupCodes() {
    const blob = new Blob([_backupCodesText()], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'popcue-admin-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
}

function finishBackupCodes() {
    if (_pendingSignIn) {
        const data = _pendingSignIn;
        _pendingSignIn = null;
        _shownBackupCodes = [];
        _completeSignIn(data);
    } else {
        // Shown from the Admins page (regenerated codes): just go back to the app
        _shownBackupCodes = [];
        document.getElementById('authSection').style.display = 'none';
        document.getElementById('app').style.display = 'grid';
        _showAuthStep('authStepPassword');
    }
}

function _completeSignIn(data) {
    _authChallenge = null;
    currentToken = data.access_token;
    currentUser = data.user;

    localStorage.setItem(TOKEN_KEY, currentToken);
    localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
    if (data.refresh_token) {
        localStorage.setItem(REFRESH_TOKEN_KEY, data.refresh_token);
    }

    _showAuthStep('authStepPassword');
    document.getElementById('authCode').value = '';
    document.getElementById('authSetupCode').value = '';
    startRefreshTimer();
    showToast('Login successful!', 'success');
    showMainPanel();
}

function logout(message) {
    stopRefreshTimer();
    restartLogin();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(TENANT_ID_KEY);
    currentToken = null;
    currentUser = null;

    const surveyForm = document.getElementById('surveyForm');
    if (surveyForm) surveyForm.reset();
    const responseSection = document.getElementById('responseSection');
    if (responseSection) responseSection.style.display = 'none';

    document.getElementById('authSection').style.display = 'flex';
    document.getElementById('app').style.display = 'none';
    document.getElementById('authEmail').value = '';
    document.getElementById('authPassword').value = '';

    showToast(typeof message === 'string' ? message : 'Logged out successfully',
              typeof message === 'string' ? 'info' : 'success');
}

function showMainPanel() {
    const authSection = document.getElementById('authSection');
    const app = document.getElementById('app');

    if (authSection) authSection.style.display = 'none';
    if (app) app.style.display = 'grid';

    // Wire up sidebar nav clicks
    const sectionMap = {
        dashboard: showDashboard,
        surveys: showSurveysList,
        create: showSurveyForm,
        notifications: showNotifications,
        email: showEmailBroadcast,
        panels: showPanels,
        'profile-questionnaires': showProfileQuestionnaires,
        'profile-attributes': showProfileAttributes,
        'backfill-demographics': showBackfillDemographics,
        'backfill-metrics': showBackfillMetrics,
        validator: showValidatorPage,
        redemptions: showRedemptions,
        'support-tickets': showSupportTickets,
        'user-quality': showUserQuality,
        geo: showGeoDistribution,
        fraud: showFraudRisk,
        admins: showAdmins,
    };
    document.querySelectorAll('.nav-item[data-section]').forEach(item => {
        item.addEventListener('click', () => sectionMap[item.dataset.section]?.());
    });

    // Wire up sidebar env toggle (auth screen toggle uses inline onclick)
    document.querySelectorAll('#sidebar .env-btn[data-env]').forEach(btn => {
        btn.addEventListener('click', () => switchEnvironment(btn.dataset.env));
    });

    loadTenants();
    showDashboard();
}

// ═════════════════════════════════════════════════════════
// ENVIRONMENT SWITCHER
// ═════════════════════════════════════════════════════════

function applyEnvironment(env) {
    API_BASE_URL = env === 'dev' ? API_URL_DEV : API_URL_PROD;

    document.querySelectorAll('.env-btn[data-env]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.env === env);
    });
}

function switchEnvironment(env) {
    const currentEnv = localStorage.getItem(ENV_KEY) || 'prod';
    if (env === currentEnv) return;

    const envName = env === 'dev' ? 'DEVELOPMENT' : 'PRODUCTION';
    if (!confirm(`Switch to ${envName} environment? You will be logged out.`)) return;

    stopRefreshTimer();
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(REFRESH_TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(TENANT_ID_KEY);
    currentToken = null;
    currentUser = null;

    localStorage.setItem(ENV_KEY, env);
    applyEnvironment(env);
    restartLogin();

    const surveyForm = document.getElementById('surveyForm');
    if (surveyForm) surveyForm.reset();
    const responseSection = document.getElementById('responseSection');
    if (responseSection) responseSection.style.display = 'none';

    document.getElementById('authSection').style.display = 'flex';
    document.getElementById('app').style.display = 'none';
    document.getElementById('authEmail').value = '';
    document.getElementById('authPassword').value = '';

    showToast(`Switched to ${envName}`, 'success');
}
