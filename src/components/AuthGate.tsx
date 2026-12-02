import React, { useState, useEffect, useCallback } from 'react';
import {
  Volume2,
  Mail,
  KeyRound,
  ShieldCheck,
  UserPlus,
  LogIn,
  ArrowRight,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Lock,
} from 'lucide-react';
import { AuthUser, PublicAuthConfig } from '../types/auth';

interface AuthGateProps {
  onAuthSuccess: (token: string, user: AuthUser) => void;
}

type AuthTab = 'login' | 'register' | 'admin';
type LoginMethod = 'otp' | 'password';

export const AuthGate: React.FC<AuthGateProps> = ({ onAuthSuccess }) => {
  const [activeTab, setActiveTab] = useState<AuthTab>('login');
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('otp');

  const [publicConfig, setPublicConfig] = useState<PublicAuthConfig>({
    accessPasswordAvailable: false,
    smtpConfigured: false,
    needsAdminSetup: false,
  });
  const [isLoadingConfig, setIsLoadingConfig] = useState<boolean>(true);

  // User Login / Register Form States
  const [email, setEmail] = useState<string>('');
  const [name, setName] = useState<string>('');
  const [otpCode, setOtpCode] = useState<string>('');
  const [otpSent, setOtpSent] = useState<boolean>(false);
  const [accessPassword, setAccessPassword] = useState<string>('');

  // Admin Login / Setup Form States
  const [adminPassword, setAdminPassword] = useState<string>('');
  const [adminConfirmPassword, setAdminConfirmPassword] = useState<string>('');

  // Submission & Feedback States
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);

  const fetchPublicConfig = useCallback(async () => {
    setIsLoadingConfig(true);
    try {
      const res = await fetch('/api/auth/public-config');
      if (res.ok) {
        const data = (await res.json()) as PublicAuthConfig;
        setPublicConfig(data);
        if (!data.accessPasswordAvailable) {
          setLoginMethod('otp');
        }
      }
    } catch {
      // Keep default safe state
    } finally {
      setIsLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    fetchPublicConfig();
  }, [fetchPublicConfig]);

  const switchTab = (tab: AuthTab) => {
    setActiveTab(tab);
    setFeedback(null);
    setAccessPassword('');
    setAdminPassword('');
    setAdminConfirmPassword('');
    if (tab === 'login') {
      fetchPublicConfig();
    }
  };

  // 1. Register Email & Send First Unique Code
  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!email.trim()) {
      setFeedback({ type: 'error', text: 'Masukkan alamat email yang valid.' });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          name: name.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal mendaftarkan email.');
      }

      setActiveTab('login');
      setLoginMethod('otp');
      setOtpSent(true);
      setOtpCode('');
      setFeedback({
        type: data.emailSent ? 'success' : 'info',
        text: data.message,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Gagal mendaftarkan email.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // 2. Request Unique Code for Registered Email
  const handleRequestOtp = async () => {
    setFeedback(null);
    if (!email.trim()) {
      setFeedback({ type: 'error', text: 'Masukkan alamat email terdaftar Anda terlebih dahulu.' });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal mengirim kode unik.');
      }

      setOtpSent(true);
      setFeedback({
        type: data.emailSent ? 'success' : 'info',
        text: data.message,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Gagal mengirim kode unik.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // 3. Verify Email + Unique Code
  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!email.trim() || !otpCode.trim()) {
      setFeedback({ type: 'error', text: 'Masukkan email dan kode unik verifikasi.' });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          code: otpCode.trim().toUpperCase(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.token) {
        throw new Error(data.error || 'Kode unik tidak valid.');
      }

      onAuthSuccess(data.token, data.user);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Gagal memverifikasi kode unik.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // 4. Login with Access Password (when enabled by Admin)
  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!email.trim() || !accessPassword) {
      setFeedback({ type: 'error', text: 'Masukkan email terdaftar dan password akses.' });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/auth/login-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(),
          password: accessPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.token) {
        throw new Error(data.error || 'Gagal masuk menggunakan password akses.');
      }

      setAccessPassword('');
      onAuthSuccess(data.token, data.user);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Gagal masuk.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  // 5. Admin First-Run Setup or Admin Login
  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    if (!adminPassword) {
      setFeedback({ type: 'error', text: 'Masukkan password Admin.' });
      return;
    }

    if (publicConfig.needsAdminSetup) {
      if (adminPassword.length < 4) {
        setFeedback({ type: 'error', text: 'Password Admin minimal 4 karakter.' });
        return;
      }
      if (adminPassword !== adminConfirmPassword) {
        setFeedback({ type: 'error', text: 'Konfirmasi password Admin tidak cocok.' });
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const endpoint = publicConfig.needsAdminSetup
        ? '/api/auth/admin-setup'
        : '/api/auth/admin-login';

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: adminPassword }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || !data.token) {
        throw new Error(data.error || 'Autentikasi Admin gagal.');
      }

      setAdminPassword('');
      setAdminConfirmPassword('');
      onAuthSuccess(data.token, data.user);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err.message || 'Autentikasi Admin gagal.' });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 sm:p-6 relative overflow-hidden">
      {/* Subtle Ambient Background */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[720px] h-[360px] bg-indigo-100/60 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-0 right-0 w-[420px] h-[320px] bg-sky-100/50 rounded-full blur-3xl pointer-events-none" />

      <div className="relative z-10 w-full max-w-md space-y-6">
        {/* Brand Header */}
        <div className="text-center space-y-2">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-linear-to-tr from-indigo-600 via-indigo-500 to-sky-400 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25">
            <Volume2 className="w-7 h-7 stroke-[2.2]" />
          </div>
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 font-sans">
              OKSTUDIO<span className="text-indigo-600">VOICE</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 mt-1">
              Masuk untuk mengakses Terjemahan Otomatis, Studio Suara & Alat Transkrip
            </p>
          </div>
        </div>

        {/* Auth Card */}
        <div className="bg-white/95 backdrop-blur-md rounded-3xl border border-slate-200/90 shadow-xl shadow-slate-200/50 overflow-hidden">
          {/* Top Mode Tabs */}
          <div className="grid grid-cols-3 p-1.5 bg-slate-100/90 border-b border-slate-200/80 gap-1">
            <button
              type="button"
              onClick={() => switchTab('login')}
              className={`py-2.5 px-2 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                activeTab === 'login'
                  ? 'bg-white text-indigo-900 shadow-xs ring-1 ring-slate-200/70'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LogIn className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>Masuk</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('register')}
              className={`py-2.5 px-2 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                activeTab === 'register'
                  ? 'bg-white text-emerald-800 shadow-xs ring-1 ring-slate-200/70'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>Daftar Email</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('admin')}
              className={`py-2.5 px-2 rounded-2xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                activeTab === 'admin'
                  ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/70'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-slate-700 shrink-0" />
              <span>Admin</span>
            </button>
          </div>

          <div className="p-6 space-y-5">
            {/* Inline Feedback Message */}
            {feedback && (
              <div
                className={`p-3.5 rounded-2xl border text-xs leading-relaxed flex items-start gap-2.5 ${
                  feedback.type === 'error'
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : 'bg-sky-50 border-sky-200 text-sky-800'
                }`}
              >
                {feedback.type === 'error' ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            {/* TAB 1: USER LOGIN */}
            {activeTab === 'login' && (
              <div className="space-y-4">
                {/* Method Switcher (only shown if Admin turned ON Access Password) */}
                {!isLoadingConfig && publicConfig.accessPasswordAvailable && (
                  <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-2xl border border-slate-200/70 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('otp');
                        setFeedback(null);
                      }}
                      className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        loginMethod === 'otp'
                          ? 'bg-white text-indigo-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Mail className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Kode Unik Email</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLoginMethod('password');
                        setFeedback(null);
                      }}
                      className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                        loginMethod === 'password'
                          ? 'bg-white text-indigo-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <KeyRound className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Password Akses</span>
                    </button>
                  </div>
                )}

                {/* LOGIN VIA UNIQUE EMAIL CODE */}
                {loginMethod === 'otp' && (
                  <form onSubmit={handleVerifyOtp} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold text-slate-700">
                        Alamat Email Terdaftar
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="nama@email.com"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    {!otpSent ? (
                      <div className="space-y-2.5">
                        <button
                          type="button"
                          onClick={handleRequestOtp}
                          disabled={isSubmitting || !email.trim()}
                          className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-md shadow-indigo-500/20 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                        >
                          <span>{isSubmitting ? 'Mengirim Kode...' : 'Kirim Kode Unik ke Email'}</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setOtpSent(true)}
                          className="w-full text-center text-xs font-semibold text-indigo-600 hover:text-indigo-800 py-1"
                        >
                          Sudah punya kode unik? Masukkan di sini
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-4 pt-1">
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <label className="block text-xs font-bold text-slate-700">
                              Kode Unik Verifikasi (6 Karakter)
                            </label>
                            <button
                              type="button"
                              onClick={handleRequestOtp}
                              disabled={isSubmitting}
                              className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 inline-flex items-center gap-1"
                            >
                              <RefreshCw className="w-3 h-3" />
                              Kirim Ulang
                            </button>
                          </div>
                          <input
                            type="text"
                            maxLength={6}
                            required
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.toUpperCase())}
                            placeholder="XXXXXX"
                            autoComplete="one-time-code"
                            className="w-full py-3 px-4 rounded-xl bg-slate-50 border border-slate-200 text-center text-lg font-mono font-extrabold tracking-[0.35em] text-slate-900 uppercase focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmitting || otpCode.trim().length < 6}
                          className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-md shadow-emerald-500/20 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                        >
                          <span>{isSubmitting ? 'Memverifikasi...' : 'Verifikasi & Masuk Aplikasi'}</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    <div className="pt-2 border-t border-slate-100 text-center">
                      <p className="text-xs text-slate-500">
                        Belum mendaftarkan email?{' '}
                        <button
                          type="button"
                          onClick={() => switchTab('register')}
                          className="font-bold text-indigo-600 hover:text-indigo-800"
                        >
                          Daftar Email Dulu
                        </button>
                      </p>
                    </div>
                  </form>
                )}

                {/* LOGIN VIA ADMIN-ENABLED ACCESS PASSWORD */}
                {loginMethod === 'password' && publicConfig.accessPasswordAvailable && (
                  <form onSubmit={handlePasswordLogin} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold text-slate-700">
                        Alamat Email Terdaftar
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="nama@email.com"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold text-slate-700">
                        Password Akses
                      </label>
                      <div className="relative">
                        <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="password"
                          required
                          value={accessPassword}
                          onChange={(e) => setAccessPassword(e.target.value)}
                          placeholder="••••••••"
                          autoComplete="off"
                          className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting || !email.trim() || !accessPassword}
                      className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-md shadow-indigo-500/20 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                    >
                      <span>{isSubmitting ? 'Memeriksa...' : 'Masuk Aplikasi'}</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    <div className="pt-2 border-t border-slate-100 text-center">
                      <p className="text-xs text-slate-500">
                        Belum punya akun email terdaftar?{' '}
                        <button
                          type="button"
                          onClick={() => switchTab('register')}
                          className="font-bold text-indigo-600 hover:text-indigo-800"
                        >
                          Daftar Email Dulu
                        </button>
                      </p>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* TAB 2: REGISTER EMAIL FIRST */}
            {activeTab === 'register' && (
              <form onSubmit={handleRegister} className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-bold text-slate-900">Pendaftaran Email Baru</h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    Daftarkan alamat email Anda terlebih dahulu. Kode unik verifikasi akan dikirim ke email tersebut untuk membuka aplikasi.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Nama Lengkap / Panggilan <span className="text-slate-400 font-normal">(Opsional)</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Masukkan nama Anda"
                    maxLength={80}
                    className="w-full px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Alamat Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="nama@email.com"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting || !email.trim()}
                  className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-md shadow-emerald-500/20 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                >
                  <span>{isSubmitting ? 'Mendaftarkan...' : 'Daftar & Kirim Kode Unik'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {/* TAB 3: ADMIN LOGIN / FIRST-RUN ADMIN SETUP */}
            {activeTab === 'admin' && (
              <form onSubmit={handleAdminSubmit} className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-bold text-slate-900">
                    {publicConfig.needsAdminSetup
                      ? 'Pengaturan Awal Dashboard Admin'
                      : 'Masuk Dashboard Admin'}
                  </h2>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    {publicConfig.needsAdminSetup
                      ? 'Buat password Admin untuk mengelola akses pengguna, kode unik email, dan password akses.'
                      : 'Masukkan password Admin untuk mengelola pengaturan akses aplikasi.'}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    {publicConfig.needsAdminSetup ? 'Buat Password Admin' : 'Password Admin'}
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      required
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="••••••••"
                      autoComplete={publicConfig.needsAdminSetup ? 'new-password' : 'off'}
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-700"
                    />
                  </div>
                </div>

                {publicConfig.needsAdminSetup && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-bold text-slate-700">
                      Konfirmasi Password Admin
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="password"
                        required
                        value={adminConfirmPassword}
                        onChange={(e) => setAdminConfirmPassword(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="new-password"
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-slate-700"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isSubmitting || !adminPassword}
                  className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold shadow-md disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>
                    {isSubmitting
                      ? 'Memproses...'
                      : publicConfig.needsAdminSetup
                      ? 'Simpan & Buka Dashboard Admin'
                      : 'Masuk Dashboard Admin'}
                  </span>
                </button>
              </form>
            )}
          </div>
        </div>

        <p className="text-center text-[11px] text-slate-400">
          Akses aplikasi dilindungi. Silakan masuk dengan akun terdaftar Anda.
        </p>
      </div>
    </div>
  );
};
