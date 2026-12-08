import { useEffect, useState } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Droplets, Eye, EyeOff, KeyRound, Lock, MapPin, Truck } from "lucide-react";
import { apiFetch, setToken } from "../../lib/api";
import stationPhoto from "../../assets/images/aqua_fabz_3d_station_1795626215366.jpg";
const LoginView = ({
  onLoginSuccess,
  onOpenDeliveryPortal,
  onBackToLanding
}) => {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [setupName, setSetupName] = useState("");
  const [setupUsername, setSetupUsername] = useState("");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirmPassword, setSetupConfirmPassword] = useState("");
  const [needsSetup, setNeedsSetup] = useState(false);
  const [checkingSetup, setCheckingSetup] = useState(true);
  const [error, setError] = useState("");
  const [lockSeconds, setLockSeconds] = useState(0);
  const [loading, setLoading] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [forgotTab, setForgotTab] = useState("request");
  const [forgotUsername, setForgotUsername] = useState("");
  const [forgotNote, setForgotNote] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [resetNewPassword, setResetNewPassword] = useState("");
  const [resetConfirmPassword, setResetConfirmPassword] = useState("");
  const [forgotSuccess, setForgotSuccess] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showSetupPassword, setShowSetupPassword] = useState(false);
  const [showSetupConfirmPassword, setShowSetupConfirmPassword] = useState(false);
  const [showRecoveryKey, setShowRecoveryKey] = useState(false);
  const [showResetNewPassword, setShowResetNewPassword] = useState(false);
  const [showResetConfirmPassword, setShowResetConfirmPassword] = useState(false);

  useEffect(() => {
    let active = true;
    apiFetch("/api/auth/setup-status")
      .then((res) => {
        if (!active) return;
        setNeedsSetup(Boolean(res?.needsSetup));
      })
      .catch(() => {
        if (active) setNeedsSetup(false);
      })
      .finally(() => {
        if (active) setCheckingSetup(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const timer = setInterval(() => {
      setLockSeconds((prev) => prev <= 1 ? 0 : prev - 1);
    }, 1e3);
    return () => clearInterval(timer);
  }, [lockSeconds]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (lockSeconds > 0) return;
    setError("");
    setLoading(true);
    try {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password })
      });
      setToken(res.token);
      onLoginSuccess(res.user);
    } catch (err) {
      const eObj = err;
      setError(eObj.message || "Login failed");
      if (eObj.status === 429 && eObj.data?.remainingSeconds) {
        setLockSeconds(Number(eObj.data.remainingSeconds));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleInitialSetup = async (e) => {
    e.preventDefault();
    setError("");
    if (setupPassword.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({
          name: setupName.trim(),
          username: setupUsername.trim(),
          password: setupPassword
        })
      });
      setToken(res.token);
      onLoginSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to create administrator account.");
    } finally {
      setLoading(false);
    }
  };

  const handleForgotRequest = async (e) => {
    e.preventDefault();
    setError("");
    setForgotSuccess("");
    if (!forgotUsername.trim()) {
      setError("Please enter your username.");
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch("/api/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({
          username: forgotUsername.trim(),
          note: forgotNote.trim()
        })
      });
      setForgotSuccess(
        res?.message ||
          "If an active account matches that username, a password reset request has been sent to the Administrator."
      );
      setForgotNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to submit password reset request.");
    } finally {
      setLoading(false);
    }
  };

  const handleResetWithKey = async (e) => {
    e.preventDefault();
    setError("");
    setForgotSuccess("");
    if (!forgotUsername.trim() || !recoveryKey.trim()) {
      setError("Username and recovery key are required.");
      return;
    }
    if (resetNewPassword.length < 6) {
      setError("New password must be at least 6 characters.");
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError("New passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch("/api/auth/reset-password-with-key", {
        method: "POST",
        body: JSON.stringify({
          username: forgotUsername.trim(),
          recoveryKey: recoveryKey.trim(),
          newPassword: resetNewPassword
        })
      });
      setForgotSuccess(res?.message || "Password has been reset. You can now log in.");
      setRecoveryKey("");
      setResetNewPassword("");
      setResetConfirmPassword("");
      setUsername(forgotUsername.trim());
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reset password.");
    } finally {
      setLoading(false);
    }
  };

  return <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {
    /* Left Station Showcase Panel */
  }
      <div className="relative lg:w-1/2 bg-slate-900 text-white flex flex-col justify-between p-8 lg:p-12 overflow-hidden">
        <img
    src={stationPhoto}
    alt="Aqua Fabz Water Refilling Station filtration and containers"
    referrerPolicy="no-referrer"
    className="absolute inset-0 h-full w-full object-cover object-center opacity-30"
    onError={(e) => {
      e.currentTarget.style.display = "none";
    }}
  />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/95 via-slate-900/80 to-slate-900/65" />

        <div className="relative z-10 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-sky-600 text-white">
            <Droplets className="h-5 w-5" />
          </div>
          <span className="font-display text-lg font-bold tracking-tight">
            Aqua Fabz Water Refilling Station
          </span>
        </div>

        <div className="relative z-10 my-12 max-w-lg space-y-5">
          <h1 className="font-display text-3xl lg:text-4xl font-bold leading-tight text-balance">
            Aqua Fabz Station Management
          </h1>
          <p className="text-sm lg:text-base text-slate-200 leading-relaxed">
            Manage counter sales, vending machines, containers, customer orders, and Binalbagan deliveries in one place.
          </p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-300 pt-2">
            <span>Counter & Vending Sales</span>
            <span aria-hidden="true">·</span>
            <span>Container Tracking</span>
            <span aria-hidden="true">·</span>
            <span>Binalbagan Delivery Map</span>
          </div>
        </div>

        <div className="relative z-10 flex flex-wrap items-center justify-between gap-4 border-t border-white/15 pt-5 text-xs text-slate-300">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-sky-400" />
            <span>Crossing Pag Asa, Brgy. Enclaro, Binalbagan</span>
          </div>
          <span className="font-mono">0917-555-0148</span>
        </div>
      </div>

      {
    /* Right Login Panel */
  }
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10 lg:p-16">
        <div className="w-full max-w-md space-y-6">
          {onBackToLanding && (
            <button
              type="button"
              onClick={onBackToLanding}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Home
            </button>
          )}
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900">
              {needsSetup ? "First-Time Admin Setup" : forgotMode ? "Forgot Password" : "Log In"}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">
              {needsSetup
                ? "Create the first Admin account to get started."
                : forgotMode
                ? "Request an Administrator reset or reset using your recovery key."
                : "Sign in with your Admin or Staff account."}
            </p>
          </div>

          {error && <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {lockSeconds > 0 ? <Lock className="h-4 w-4 shrink-0 text-red-600 mt-0.5" /> : <AlertCircle className="h-4 w-4 shrink-0 text-red-600 mt-0.5" />}
              <div>
                <p>{error}</p>
                {lockSeconds > 0 && <p className="mt-1 font-mono text-xs font-semibold">
                    Retry available in {lockSeconds}s
                  </p>}
              </div>
            </div>}

          {forgotSuccess && <div className="flex items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
              <p>{forgotSuccess}</p>
            </div>}

          {checkingSetup ? (
            <div className="rounded-xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
              Checking account configuration...
            </div>
          ) : needsSetup ? (
            <form onSubmit={handleInitialSetup} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div>
                <label htmlFor="setup-name" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Administrator Full Name
                </label>
                <input
                  id="setup-name"
                  type="text"
                  value={setupName}
                  onChange={(e) => setSetupName(e.target.value)}
                  placeholder="Enter full name"
                  required
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div>
                <label htmlFor="setup-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Username
                </label>
                <input
                  id="setup-username"
                  type="text"
                  autoComplete="username"
                  value={setupUsername}
                  onChange={(e) => setSetupUsername(e.target.value)}
                  placeholder="Choose an admin username"
                  required
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div>
                <label htmlFor="setup-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="setup-password"
                    type={showSetupPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    required
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupPassword((v) => !v)}
                    aria-label={showSetupPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                  >
                    {showSetupPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="setup-confirm-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <input
                    id="setup-confirm-password"
                    type={showSetupConfirmPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={setupConfirmPassword}
                    onChange={(e) => setSetupConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    required
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupConfirmPassword((v) => !v)}
                    aria-label={showSetupConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                  >
                    {showSetupConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {loading ? "Creating Account..." : "Create Administrator Account"}
              </button>
            </form>
          ) : forgotMode ? (
            <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => {
                      setForgotTab("request");
                      setError("");
                      setForgotSuccess("");
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      forgotTab === "request" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Ask Admin to Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotTab("key");
                      setError("");
                      setForgotSuccess("");
                    }}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                      forgotTab === "key" ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Use Recovery Key
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setForgotMode(false);
                    setError("");
                    setForgotSuccess("");
                  }}
                  className="text-xs font-semibold text-slate-600 hover:text-slate-900"
                >
                  Back to Log In
                </button>
              </div>

              {forgotTab === "request" ? (
                <form onSubmit={handleForgotRequest} className="space-y-4">
                  <p className="text-xs text-slate-600">
                    For Staff accounts: enter your username to notify the Administrator, who can set a temporary password for you in Staff & Drivers.
                  </p>
                  <div>
                    <label htmlFor="forgot-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Username
                    </label>
                    <input
                      id="forgot-username"
                      type="text"
                      autoComplete="username"
                      value={forgotUsername}
                      onChange={(e) => setForgotUsername(e.target.value)}
                      placeholder="Enter your username"
                      required
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                  <div>
                    <label htmlFor="forgot-note" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Note for Administrator (Optional)
                    </label>
                    <input
                      id="forgot-note"
                      type="text"
                      value={forgotNote}
                      onChange={(e) => setForgotNote(e.target.value)}
                      placeholder="e.g. Forgot password, please reset"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {loading ? "Sending Request..." : "Send Password Reset Request"}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleResetWithKey} className="space-y-4">
                  <p className="text-xs text-slate-600">
                    For Administrator or emergency reset using the server recovery key.
                  </p>
                  <div>
                    <label htmlFor="reset-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Username
                    </label>
                    <input
                      id="reset-username"
                      type="text"
                      autoComplete="username"
                      value={forgotUsername}
                      onChange={(e) => setForgotUsername(e.target.value)}
                      placeholder="Enter your username"
                      required
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                    />
                  </div>
                  <div>
                    <label htmlFor="reset-key" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Recovery Key
                    </label>
                    <div className="relative">
                      <input
                        id="reset-key"
                        type={showRecoveryKey ? "text" : "password"}
                        value={recoveryKey}
                        onChange={(e) => setRecoveryKey(e.target.value)}
                        placeholder="Enter server recovery key"
                        required
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowRecoveryKey((v) => !v)}
                        aria-label={showRecoveryKey ? "Hide recovery key" : "Show recovery key"}
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                      >
                        {showRecoveryKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reset-new-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-password"
                        type={showResetNewPassword ? "text" : "password"}
                        autoComplete="new-password"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder="Minimum 6 characters"
                        required
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetNewPassword((v) => !v)}
                        aria-label={showResetNewPassword ? "Hide new password" : "Show new password"}
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                      >
                        {showResetNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="reset-confirm-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Confirm New Password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-confirm-password"
                        type={showResetConfirmPassword ? "text" : "password"}
                        autoComplete="new-password"
                        value={resetConfirmPassword}
                        onChange={(e) => setResetConfirmPassword(e.target.value)}
                        placeholder="Re-enter new password"
                        required
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetConfirmPassword((v) => !v)}
                        aria-label={showResetConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                        className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                      >
                        {showResetConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <KeyRound className="h-4 w-4" />
                    {loading ? "Resetting..." : "Reset Password"}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
              <div>
                <label htmlFor="login-username" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Username
                </label>
                <input
                  id="login-username"
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter your username"
                  required
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    required
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setForgotMode(true);
                      setForgotTab("request");
                      setForgotUsername(username);
                      setForgotNote("");
                      setRecoveryKey("");
                      setResetNewPassword("");
                      setResetConfirmPassword("");
                      setError("");
                      setForgotSuccess("");
                    }}
                    className="text-xs font-semibold text-sky-700 hover:text-sky-800 hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || lockSeconds > 0}
                className="w-full rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {lockSeconds > 0 ? `Locked (${lockSeconds}s)` : loading ? "Signing in..." : "Log In"}
              </button>
            </form>
          )}

          {
    /* Delivery Personnel No-Login Reference Access (UC24 Business Rule) */
  }
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Delivery Drivers — No Login Needed
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  Open the view-only delivery sheet and map for today's deliveries.
                </p>
              </div>
              <Truck className="h-5 w-5 shrink-0 text-sky-600" />
            </div>
            <button
              type="button"
              onClick={onOpenDeliveryPortal}
              className="mt-3.5 w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50"
            >
              Open Delivery Sheet
            </button>
          </div>
        </div>
      </div>
    </div>;
};
export {
  LoginView
};
