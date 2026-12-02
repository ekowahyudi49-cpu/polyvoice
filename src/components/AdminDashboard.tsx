import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  LogOut,
  ArrowRight,
  KeyRound,
  Mail,
  Users,
  Trash2,
  UserPlus,
  Send,
  Copy,
  Check,
  RefreshCw,
  Lock,
  Power,
  Server,
} from 'lucide-react';

interface AdminOverviewData {
  users: {
    email: string;
    name: string;
    active: boolean;
    createdAt: number;
    lastLoginAt: number | null;
  }[];
  settings: {
    accessPasswordEnabled: boolean;
    hasAccessPassword: boolean;
    envAdminPasscodeActive: boolean;
    smtp: {
      configured: boolean;
      source: 'env' | 'admin' | 'none';
      host: string;
      port: number;
      secure: boolean;
      user: string;
      from: string;
      hasPassword: boolean;
    };
  };
  pendingOtps: {
    email: string;
    createdAt: number;
    expiresAt: number;
    previewCode: string | null;
  }[];
}

interface AdminDashboardProps {
  authToken: string;
  onEnterApp: () => void;
  onLogout: () => void;
  onAuthExpired: () => void;
  showToast: (text: string, type?: 'success' | 'error' | 'info') => void;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  authToken,
  onEnterApp,
  onLogout,
  onAuthExpired,
  showToast,
}) => {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  // Access Password Settings
  const [accessPasswordInput, setAccessPasswordInput] = useState<string>('');
  const [accessEnabledDraft, setAccessEnabledDraft] = useState<boolean>(false);

  // Add User Form
  const [newUserEmail, setNewUserEmail] = useState<string>('');
  const [newUserName, setNewUserName] = useState<string>('');

  // SMTP Settings Form
  const [smtpHost, setSmtpHost] = useState<string>('');
  const [smtpPort, setSmtpPort] = useState<number>(587);
  const [smtpSecure, setSmtpSecure] = useState<boolean>(false);
  const [smtpUser, setSmtpUser] = useState<string>('');
  const [smtpPass, setSmtpPass] = useState<string>('');
  const [smtpFrom, setSmtpFrom] = useState<string>('');
  const [testEmail, setTestEmail] = useState<string>('');

  // Change Admin Password Form
  const [currentAdminPwd, setCurrentAdminPwd] = useState<string>('');
  const [newAdminPwd, setNewAdminPwd] = useState<string>('');
  const [confirmAdminPwd, setConfirmAdminPwd] = useState<string>('');

  // Copy helper
  const [copiedCodeEmail, setCopiedCodeEmail] = useState<string | null>(null);

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${authToken}`,
  };

  const fetchOverview = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/admin/overview', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal memuat data dashboard admin.');
      }
      setOverview(data);
      setAccessEnabledDraft(data.settings.accessPasswordEnabled);
      setSmtpHost(data.settings.smtp.host || '');
      setSmtpPort(data.settings.smtp.port || 587);
      setSmtpSecure(Boolean(data.settings.smtp.secure));
      setSmtpUser(data.settings.smtp.user || '');
      setSmtpFrom(data.settings.smtp.from || '');
    } catch (err: any) {
      showToast(err.message || 'Gagal memuat dashboard admin.', 'error');
    } finally {
      setIsLoading(false);
    }
  }, [authToken, onAuthExpired, showToast]);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  // Toggle Access Password Mode directly
  const handleToggleAccessPassword = async () => {
    if (!overview) return;
    const nextEnabled = !overview.settings.accessPasswordEnabled;

    if (nextEnabled && !overview.settings.hasAccessPassword && !accessPasswordInput) {
      showToast('Isi password akses baru terlebih dahulu sebelum mengaktifkannya.', 'error');
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/access-password', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: nextEnabled,
          newPassword: accessPasswordInput || undefined,
        }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal mengubah status password akses.');
      }
      setAccessPasswordInput('');
      showToast(data.message, 'success');
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal memperbarui pengaturan.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Save Access Password + Status
  const handleSaveAccessPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/access-password', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          enabled: accessEnabledDraft,
          newPassword: accessPasswordInput || undefined,
        }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal menyimpan password akses.');
      }
      setAccessPasswordInput('');
      showToast(data.message, 'success');
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan password akses.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Add User Email Manually
  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserEmail.trim()) return;
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          email: newUserEmail.trim(),
          name: newUserName.trim(),
        }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal menambahkan email.');
      }
      setNewUserEmail('');
      setNewUserName('');
      showToast('Email pengguna berhasil ditambahkan!', 'success');
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal menambahkan email.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Toggle User Active/Inactive
  const handleToggleUserActive = async (email: string, currentActive: boolean) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ email, active: !currentActive }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal mengubah status pengguna.');
      }
      showToast(
        !currentActive ? `Akses ${email} diaktifkan.` : `Akses ${email} dinonaktifkan.`,
        'info'
      );
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal mengubah status pengguna.', 'error');
    }
  };

  // Delete User
  const handleDeleteUser = async (email: string) => {
    try {
      const res = await fetch('/api/admin/users', {
        method: 'DELETE',
        headers: authHeaders,
        body: JSON.stringify({ email }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal menghapus pengguna.');
      }
      showToast(`Email ${email} dihapus dari daftar.`, 'info');
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus pengguna.', 'error');
    }
  };

  // Save SMTP Settings
  const handleSaveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/smtp', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          host: smtpHost.trim(),
          port: Number(smtpPort) || 587,
          secure: smtpSecure,
          user: smtpUser.trim(),
          pass: smtpPass || undefined,
          from: smtpFrom.trim(),
        }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal menyimpan pengaturan SMTP.');
      }
      setSmtpPass('');
      showToast(data.message || 'Pengaturan SMTP disimpan.', 'success');
      await fetchOverview();
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan SMTP.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Test SMTP Email Delivery
  const handleTestSmtp = async () => {
    if (!testEmail.trim()) {
      showToast('Masukkan alamat email tujuan untuk pengetesan.', 'error');
      return;
    }
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/smtp-test', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ testEmail: testEmail.trim() }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal mengirim email tes.');
      }
      showToast(data.message, 'success');
    } catch (err: any) {
      showToast(err.message || 'Gagal mengirim email tes.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Update Admin Password
  const handleUpdateAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentAdminPwd || !newAdminPwd) {
      showToast('Lengkapi password saat ini dan password baru.', 'error');
      return;
    }
    if (newAdminPwd !== confirmAdminPwd) {
      showToast('Konfirmasi password Admin baru tidak cocok.', 'error');
      return;
    }
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/admin-password', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: currentAdminPwd,
          newPassword: newAdminPwd,
        }),
      });
      if (res.status === 401 || res.status === 403) {
        onAuthExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal memperbarui password Admin.');
      }
      setCurrentAdminPwd('');
      setNewAdminPwd('');
      setConfirmAdminPwd('');
      showToast(data.message, 'success');
    } catch (err: any) {
      showToast(err.message || 'Gagal memperbarui password Admin.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleCopyOtpPreview = (email: string, code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCodeEmail(email);
    showToast(`Kode unik untuk ${email} disalin.`, 'success');
    setTimeout(() => setCopiedCodeEmail(null), 2000);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Admin Top Header */}
      <header className="bg-slate-900 text-white border-b border-slate-800 sticky top-0 z-30 shadow-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-600 flex items-center justify-center shadow-inner">
              <ShieldCheck className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold tracking-tight">
                Dashboard Admin — OKSTUDIOVOICE
              </h1>
              <p className="text-[11px] text-slate-400">
                Kelola akses email pengguna, password akses, dan pengiriman kode unik
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchOverview}
              disabled={isLoading}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
              title="Muat ulang data"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={onEnterApp}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors"
            >
              <span>Buka Aplikasi Utama</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-rose-600 text-slate-200 hover:text-white text-xs font-bold transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Keluar</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {isLoading && !overview ? (
          <div className="bg-white rounded-3xl p-12 border border-slate-200 text-center space-y-3">
            <div className="w-9 h-9 border-4 border-indigo-200 border-t-indigo-600 rounded-full animate-spin mx-auto" />
            <p className="text-sm font-semibold text-slate-600">Memuat panel admin...</p>
          </div>
        ) : overview ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* LEFT COLUMN (6 cols): Access Password Control + Admin Security */}
            <div className="lg:col-span-6 space-y-6">
              {/* CARD 1: Toggleable Access Password */}
              <section className="bg-white rounded-3xl p-5 sm:p-6 border border-slate-200/90 shadow-xs space-y-4">
                <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                      <KeyRound className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        Password Akses Pengguna
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                        Izinkan email terdaftar masuk menggunakan password akses, atau matikan agar hanya bisa masuk lewat kode unik email.
                      </p>
                    </div>
                  </div>

                  {/* Manual ON/OFF Toggle */}
                  <button
                    type="button"
                    onClick={handleToggleAccessPassword}
                    disabled={isSaving}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 ${
                      overview.settings.accessPasswordEnabled
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{overview.settings.accessPasswordEnabled ? 'AKTIF' : 'DIMATIKAN'}</span>
                  </button>
                </div>

                <form onSubmit={handleSaveAccessPassword} className="space-y-4">
                  <div className="flex items-center justify-between p-3 rounded-2xl bg-slate-50 border border-slate-200/70">
                    <div>
                      <p className="text-xs font-bold text-slate-800">Status Login Password Akses</p>
                      <p className="text-[11px] text-slate-500">
                        {overview.settings.accessPasswordEnabled
                          ? 'Pengguna terdaftar dapat memilih login dengan password akses.'
                          : 'Dimatikan secara manual. Login hanya melalui kode unik email.'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={accessEnabledDraft}
                      onChange={(e) => setAccessEnabledDraft(e.target.checked)}
                      className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-xs font-bold text-slate-700">
                      {overview.settings.hasAccessPassword
                        ? 'Perbarui Password Akses (Opsional)'
                        : 'Atur Password Akses Baru'}
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="password"
                        value={accessPasswordInput}
                        onChange={(e) => setAccessPasswordInput(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="new-password"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSaving}
                    className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-bold shadow-xs disabled:opacity-50 transition-colors"
                  >
                    {isSaving ? 'Menyimpan...' : 'Simpan Pengaturan Password Akses'}
                  </button>
                </form>
              </section>

              {/* CARD 2: Pending Unique Codes & SMTP Email Config */}
              <section className="bg-white rounded-3xl p-5 sm:p-6 border border-slate-200/90 shadow-xs space-y-4">
                <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center shrink-0">
                      <Server className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        Pengiriman Email Kode Unik (SMTP)
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Status:{' '}
                        <strong
                          className={
                            overview.settings.smtp.configured
                              ? 'text-emerald-600'
                              : 'text-amber-600'
                          }
                        >
                          {overview.settings.smtp.configured
                            ? `Aktif (${overview.settings.smtp.source === 'env' ? 'Environment Secrets' : 'Dashboard Admin'})`
                            : 'Belum Dikonfigurasi'}
                        </strong>
                      </p>
                    </div>
                  </div>
                </div>

                {/* Active Pending OTPs (with previewCode if SMTP is not configured) */}
                {overview.pendingOtps.length > 0 && (
                  <div className="p-3.5 rounded-2xl bg-amber-50/80 border border-amber-200/80 space-y-2.5">
                    <p className="text-xs font-bold text-amber-900">
                      Permintaan Kode Unik Aktif ({overview.pendingOtps.length})
                    </p>
                    <div className="space-y-2">
                      {overview.pendingOtps.map((otp) => (
                        <div
                          key={otp.email}
                          className="p-2.5 rounded-xl bg-white border border-amber-200/60 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 truncate">{otp.email}</p>
                            <p className="text-[11px] text-slate-500">
                              Berlaku s/d {new Date(otp.expiresAt).toLocaleTimeString('id-ID')}
                            </p>
                          </div>
                          {otp.previewCode ? (
                            <button
                              type="button"
                              onClick={() => handleCopyOtpPreview(otp.email, otp.previewCode!)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 font-mono font-bold border border-indigo-200 shrink-0"
                            >
                              <span>{otp.previewCode}</span>
                              {copiedCodeEmail === otp.email ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          ) : (
                            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-1 rounded-lg">
                              Terkirim via Email
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {overview.settings.smtp.source === 'env' ? (
                  <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-xl border border-slate-200">
                    Konfigurasi SMTP dikelola melalui variabel lingkungan server (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`).
                  </p>
                ) : (
                  <form onSubmit={handleSaveSmtp} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <div className="sm:col-span-2 space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Host SMTP</label>
                        <input
                          type="text"
                          value={smtpHost}
                          onChange={(e) => setSmtpHost(e.target.value)}
                          placeholder="smtp.gmail.com"
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Port</label>
                        <input
                          type="number"
                          value={smtpPort}
                          onChange={(e) => setSmtpPort(Number(e.target.value))}
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Username / Email SMTP</label>
                        <input
                          type="text"
                          value={smtpUser}
                          onChange={(e) => setSmtpUser(e.target.value)}
                          placeholder="pengirim@domain.com"
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Password SMTP</label>
                        <input
                          type="password"
                          value={smtpPass}
                          onChange={(e) => setSmtpPass(e.target.value)}
                          placeholder="••••••••"
                          autoComplete="new-password"
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Email Pengirim (From)</label>
                        <input
                          type="text"
                          value={smtpFrom}
                          onChange={(e) => setSmtpFrom(e.target.value)}
                          placeholder="OKSTUDIOVOICE <no-reply@domain.com>"
                          className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <label className="flex items-center gap-2 pt-4 cursor-pointer text-xs font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={smtpSecure}
                          onChange={(e) => setSmtpSecure(e.target.checked)}
                          className="w-4 h-4 accent-indigo-600 rounded"
                        />
                        <span>Gunakan SSL/TLS (Port 465)</span>
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={isSaving}
                      className="w-full py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold transition-colors"
                    >
                      Simpan Pengaturan SMTP
                    </button>
                  </form>
                )}

                {/* SMTP Test Delivery */}
                {overview.settings.smtp.configured && (
                  <div className="pt-3 border-t border-slate-100 flex gap-2">
                    <input
                      type="email"
                      value={testEmail}
                      onChange={(e) => setTestEmail(e.target.value)}
                      placeholder="Email tujuan untuk tes kirim..."
                      className="flex-1 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={handleTestSmtp}
                      disabled={isSaving}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Tes Email</span>
                    </button>
                  </div>
                )}
              </section>

              {/* CARD 3: Update Admin Password */}
              <section className="bg-white rounded-3xl p-5 sm:p-6 border border-slate-200/90 shadow-xs space-y-4">
                <div className="flex items-center gap-3 border-b border-slate-100 pb-3">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center">
                    <Lock className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Keamanan Password Admin</h2>
                    <p className="text-[11px] text-slate-500">Perbarui password untuk membuka Dashboard Admin</p>
                  </div>
                </div>

                {overview.settings.envAdminPasscodeActive ? (
                  <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-xl border border-slate-200">
                    Password Admin saat ini dikunci oleh variabel lingkungan `ADMIN_PASSCODE` pada Settings &gt; Secrets.
                  </p>
                ) : (
                  <form onSubmit={handleUpdateAdminPassword} className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-bold text-slate-700">Password Admin Saat Ini</label>
                      <input
                        type="password"
                        required
                        value={currentAdminPwd}
                        onChange={(e) => setCurrentAdminPwd(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="off"
                        className="w-full px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-700"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Password Admin Baru</label>
                        <input
                          type="password"
                          required
                          value={newAdminPwd}
                          onChange={(e) => setNewAdminPwd(e.target.value)}
                          placeholder="••••••••"
                          autoComplete="new-password"
                          className="w-full px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-700"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-bold text-slate-700">Ulangi Password Baru</label>
                        <input
                          type="password"
                          required
                          value={confirmAdminPwd}
                          onChange={(e) => setConfirmAdminPwd(e.target.value)}
                          placeholder="••••••••"
                          autoComplete="new-password"
                          className="w-full px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-700"
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={isSaving}
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                    >
                      Ubah Password Admin
                    </button>
                  </form>
                )}
              </section>
            </div>

            {/* RIGHT COLUMN (6 cols): Registered Email Users Management */}
            <div className="lg:col-span-6 space-y-6">
              <section className="bg-white rounded-3xl p-5 sm:p-6 border border-slate-200/90 shadow-xs space-y-5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <Users className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-sm sm:text-base font-bold text-slate-900">
                        Email Pengguna Terdaftar ({overview.users.length})
                      </h2>
                      <p className="text-xs text-slate-500">
                        Hanya email aktif yang diizinkan mengakses aplikasi
                      </p>
                    </div>
                  </div>
                </div>

                {/* Add User Manually */}
                <form onSubmit={handleAddUser} className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2.5">
                  <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-emerald-600" />
                    Tambah Email Pengguna Secara Manual
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="email"
                      required
                      value={newUserEmail}
                      onChange={(e) => setNewUserEmail(e.target.value)}
                      placeholder="pengguna@email.com"
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <input
                      type="text"
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      placeholder="Nama (opsional)"
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isSaving || !newUserEmail.trim()}
                    className="w-full py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    Tambahkan Email
                  </button>
                </form>

                {/* Users List */}
                {overview.users.length === 0 ? (
                  <div className="text-center py-10 px-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50/50 space-y-1.5">
                    <Mail className="w-8 h-8 text-slate-300 mx-auto" />
                    <p className="text-sm font-bold text-slate-700">Belum Ada Email Terdaftar</p>
                    <p className="text-xs text-slate-500">
                      Pengguna dapat mendaftar lewat halaman login atau Anda dapat menambahkannya di atas.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto pr-1">
                    {overview.users.map((user) => (
                      <div
                        key={user.email}
                        className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                              {user.email}
                            </p>
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                user.active
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border border-rose-200'
                              }`}
                            >
                              {user.active ? 'Aktif' : 'Nonaktif'}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Nama: {user.name} • Terdaftar: {new Date(user.createdAt).toLocaleDateString('id-ID')}
                            {user.lastLoginAt
                              ? ` • Terakhir masuk: ${new Date(user.lastLoginAt).toLocaleString('id-ID')}`
                              : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleUserActive(user.email, user.active)}
                            className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-colors ${
                              user.active
                                ? 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'
                                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200'
                            }`}
                          >
                            {user.active ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteUser(user.email)}
                            className="p-1.5 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                            title="Hapus email"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        ) : null}
      </main>
    </div>
  );
};
