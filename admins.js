// ═════════════════════════════════════════════════════════
// ADMINS
// Everyone who can sign in to the panel. Super admins (set in the database:
// admin@popcue.com, admin-dev@popcue.com) can add admins, remove them, and
// reset a lost authenticator. Other admins see the list only; the API
// enforces the same rule.
// Depends on app.js globals: API_BASE_URL, currentUser, fetchWithAuth, showToast
// ═════════════════════════════════════════════════════════

let _admins = [];

function _adminEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function _isSuperAdmin() {
    return !!(currentUser && currentUser.is_super_admin);
}

async function _adminApiError(response, fallback) {
    try {
        const body = await response.json();
        if (typeof body.detail === 'string') return body.detail;
        if (Array.isArray(body.detail) && body.detail[0]?.msg) return body.detail[0].msg;
    } catch (e) { /* not JSON */ }
    return `${fallback} (HTTP ${response.status})`;
}

async function showAdmins() {
    hideAllSections();
    document.getElementById('adminsSection').style.display = 'block';
    setActiveTab('admins');
    await _refreshMe();
    document.getElementById('adminCreateCard').style.display = _isSuperAdmin() ? '' : 'none';
    await loadAdmins();
}

// The stored user may predate the super-admin flag; ask the server.
async function _refreshMe() {
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/auth/me`);
        if (!response.ok) return;
        const me = await response.json();
        currentUser = { ...(currentUser || {}), ...me };
        localStorage.setItem(USER_KEY, JSON.stringify(currentUser));
    } catch (e) { /* keep what we have */ }
}

async function loadAdmins() {
    const tbody = document.getElementById('adminsTableBody');
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:40px;">Loading…</td></tr>';
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/admins`);
        if (!response.ok) throw new Error(await _adminApiError(response, 'Could not load admins'));
        const data = await response.json();
        _admins = data.admins || [];
        renderAdmins();
    } catch (error) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:40px; color:#c62828;">${_adminEsc(error.message)}</td></tr>`;
    }
}

function renderAdmins() {
    const tbody = document.getElementById('adminsTableBody');
    if (!_admins.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; padding:40px;">No admins</td></tr>';
        return;
    }
    const me = currentUser && currentUser.user_id;
    const canManage = _isSuperAdmin();
    tbody.innerHTML = _admins.map(a => {
        const isMe = a.user_id === me;
        const role = a.is_super_admin
            ? '<span class="badge badge-brand">Super admin</span>'
            : '<span class="badge">Admin</span>';
        const twoStep = a.two_factor_enabled
            ? '<span class="badge badge-success">On</span>'
            : '<span class="badge badge-warning">Set up at next sign-in</span>';
        const last = a.last_login ? new Date(a.last_login).toLocaleString() : 'Never';
        let actions = '';
        if (canManage && !a.is_super_admin && !isMe) {
            actions = `
                <button class="btn btn-secondary btn-sm" onclick="resetAdminTwoFactor('${a.user_id}')" ${a.two_factor_enabled ? '' : 'disabled'}>Reset 2-step</button>
                <button class="btn btn-danger btn-sm" onclick="removeAdmin('${a.user_id}')">Remove</button>`;
        }
        return `<tr>
            <td>${_adminEsc(a.full_name || '')}${isMe ? ' <span class="badge">You</span>' : ''}</td>
            <td>${_adminEsc(a.email)}</td>
            <td>${role}</td>
            <td>${twoStep}</td>
            <td>${_adminEsc(last)}</td>
            <td style="text-align:right; white-space:nowrap;">${actions}</td>
        </tr>`;
    }).join('');
}

function generateAdminPassword() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
    const bytes = new Uint32Array(16);
    crypto.getRandomValues(bytes);
    document.getElementById('newAdminPassword').value =
        Array.from(bytes, b => chars[b % chars.length]).join('');
}

function copyAdminPassword() {
    const value = document.getElementById('newAdminPassword').value;
    if (!value) return;
    navigator.clipboard.writeText(value)
        .then(() => showToast('Password copied', 'success'))
        .catch(() => showToast('Copy failed', 'error'));
}

async function createAdmin() {
    const full_name = document.getElementById('newAdminName').value.trim();
    const email = document.getElementById('newAdminEmail').value.trim();
    const password = document.getElementById('newAdminPassword').value;
    if (password.length < 12) {
        showToast('Password must be at least 12 characters', 'error');
        return;
    }
    const btn = document.getElementById('adminCreateBtn');
    btn.disabled = true;
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/admins`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ full_name, email, password })
        });
        if (!response.ok) throw new Error(await _adminApiError(response, 'Could not add admin'));
        document.getElementById('adminCreateForm').reset();
        showToast(`${email} added. Send them the password privately; they set up their authenticator at first sign-in.`, 'success');
        await loadAdmins();
    } catch (error) {
        showToast(error.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function removeAdmin(userId) {
    const admin = _admins.find(a => a.user_id === userId);
    if (!admin) return;
    if (!confirm(`Remove admin access for ${admin.email}?\n\nThey are signed out right away and can no longer sign in. Their account and history are kept.`)) return;
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/admins/${userId}`, { method: 'DELETE' });
        if (!response.ok) throw new Error(await _adminApiError(response, 'Could not remove admin'));
        showToast(`${admin.email} removed`, 'success');
        await loadAdmins();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

async function resetAdminTwoFactor(userId) {
    const admin = _admins.find(a => a.user_id === userId);
    if (!admin) return;
    if (!confirm(`Reset two-step verification for ${admin.email}?\n\nUse this when they lost their phone. They are signed out and scan a new QR code at their next sign-in.`)) return;
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/admins/${userId}/reset-2fa`, { method: 'POST' });
        if (!response.ok) throw new Error(await _adminApiError(response, 'Could not reset two-step verification'));
        showToast(`Two-step verification reset for ${admin.email}`, 'success');
        await loadAdmins();
    } catch (error) {
        showToast(error.message, 'error');
    }
}

// New backup codes for the signed-in admin (old ones stop working)
async function regenerateMyBackupCodes() {
    const code = prompt('New backup codes replace your old ones.\n\nEnter the current 6-digit code from your authenticator app:');
    if (!code) return;
    try {
        const response = await fetchWithAuth(`${API_BASE_URL}/api/v1/admin/auth/2fa/backup-codes/regenerate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: code.trim() })
        });
        if (!response.ok) throw new Error(await _adminApiError(response, 'Could not make new backup codes'));
        const data = await response.json();
        // Reuse the sign-in screen's one-time backup code view
        document.getElementById('app').style.display = 'none';
        document.getElementById('authSection').style.display = 'flex';
        _showBackupCodeList(data.backup_codes || []);
    } catch (error) {
        showToast(error.message, 'error');
    }
}
