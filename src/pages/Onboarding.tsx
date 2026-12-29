import { useMemo, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Check, Gamepad2, Minus, RadioTower, ShieldCheck, Sparkles, Square, Users, X, Zap } from "lucide-react";
import { useApp } from "../state/AppContext";
import { Avatar, MashForgeMark, MashForgeWordmark } from "../components/Brand";
import { AVATAR_COLORS, AVATAR_EMOJIS, LAUNCH_FEATURES } from "../lib/constants";
import { classNames, handleize } from "../lib/format";

export function Onboarding() {
  const navigate = useNavigate();
  const location = useLocation();
  const { booting, profile, profiles, createProfile, login, switchProfile } = useApp();
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [handleTouched, setHandleTouched] = useState(false);
  const [password, setPassword] = useState("");
  const [loginHandle, setLoginHandle] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [color, setColor] = useState(AVATAR_COLORS[0]);
  const [emoji, setEmoji] = useState(AVATAR_EMOJIS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [showSignIn, setShowSignIn] = useState(false);
  const from = (location.state as { from?: string } | null)?.from || "/discover";

  const effectiveHandle = useMemo(() => (handleTouched ? handle : handleize(name || "player")), [handle, handleTouched, name]);
  const preview = useMemo(
    () => ({ name: name.trim() || "New player", avatarColor: color, avatarEmoji: emoji }),
    [color, emoji, name],
  );
  const existingProfiles = useMemo(() => profiles.filter((p) => !p.id.startsWith("bot-")), [profiles]);
  const isLoopbackHost = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname);
  const isRemoteServer = window.mashforge ? window.mashforge.isRemoteServer : !isLoopbackHost;

  if (booting) {
    return (
      <div className="loading-screen">
        <div className="loading-brand">
          <MashForgeMark size={48} />
          <span>Waking up MashForge…</span>
        </div>
      </div>
    );
  }
  if (profile) return <Navigate to={from} replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (clean.length < 2) {
      setError("Give your profile a name with at least 2 characters.");
      return;
    }
    if (isRemoteServer && password.trim().length < 8) {
      setError("Choose a password of at least 8 characters to create a profile on this shared server.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createProfile({
        name: clean,
        handle: handleTouched && handle.trim() ? handle.trim() : undefined,
        avatarColor: color,
        avatarEmoji: emoji,
        password: password.trim() || undefined,
      });
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your profile.");
    } finally {
      setBusy(false);
    }
  };

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginHandle.trim() || !loginPassword) {
      setSignInError("Enter your handle and network password.");
      return;
    }
    setBusy(true);
    setSignInError(null);
    try {
      await login({ handle: loginHandle.trim().replace(/^@+/, ""), password: loginPassword, deviceName: "MashForge" });
      navigate(from, { replace: true });
    } catch (err) {
      setSignInError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setBusy(false);
    }
  };

  const quickStart = async () => {
    setBusy(true);
    setError(null);
    try {
      const n = `Player ${Math.floor(100 + Math.random() * 900)}`;
      await createProfile({
        name: n,
        handle: handleize(n) + Math.floor(10 + Math.random() * 89),
        avatarColor: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
        avatarEmoji: AVATAR_EMOJIS[Math.floor(Math.random() * AVATAR_EMOJIS.length)],
      });
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your profile.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="onboarding">
      <div className="onboarding-bg" aria-hidden="true">
        <div className="onboarding-glow g1" />
        <div className="onboarding-glow g2" />
        <div className="onboarding-grid" />
      </div>
      <div className="onboarding-top" style={window.mashforge?.isElectron ? ({ WebkitAppRegion: "drag" } as React.CSSProperties) : undefined}>
        <div className="onboarding-brand">
          <MashForgeMark size={34} />
          <MashForgeWordmark height={26} />
        </div>
        <div className="row" style={{ gap: 8, ...(window.mashforge?.isElectron ? ({ WebkitAppRegion: "no-drag" } as React.CSSProperties) : {}) }}>
          <span className="pill pill-glass">
            <span className="live-dot" /> Ready to play
          </span>
          {window.mashforge?.isElectron && (
            <div className="window-controls">
              <button type="button" className="win-btn" onClick={() => window.mashforge?.minimize()} aria-label="Minimize">
                <Minus size={14} />
              </button>
              <button type="button" className="win-btn" onClick={() => window.mashforge?.maximize()} aria-label="Maximize">
                <Square size={12} />
              </button>
              <button type="button" className="win-btn win-close" onClick={() => window.mashforge?.close()} aria-label="Close">
                <X size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="onboarding-main">
        <section className="onboarding-hero">
          <div className="onboarding-eyebrow">
            <Sparkles size={14} /> Mashups and mods for the games you own
          </div>
          <h1>
            Build mashups.
            <br />
            <span className="grad">Create mods.</span>
            <br />
            Invite friends.
          </h1>
          <p className="onboarding-lede">
            Add your games, create mashups with AI, and play with friends. Everything runs through your MashForge server.
          </p>
          <div className="onboarding-steps">
            {LAUNCH_FEATURES.map((f, i) => {
              const Icon = i === 0 ? Sparkles : i === 1 ? Zap : RadioTower;
              return (
                <div className="onboarding-step" key={f.title}>
                  <span className="onboarding-step-icon">
                    <Icon size={16} />
                  </span>
                  <div>
                    <div className="onboarding-step-title">{f.title}</div>
                    <div className="onboarding-step-body">{f.body}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="onboarding-trust">
            <ShieldCheck size={14} /> No account required. Your data stays on your MashForge server.
          </div>
        </section>
        <section className="onboarding-card">
          <div className="onboarding-card-head">
            <div className="onboarding-card-title">Create your profile</div>
            <div className="onboarding-card-sub">Just a display name to get started. You can change everything later.</div>
          </div>
          <form onSubmit={submit} className="onboarding-form">
            <div className="onboarding-preview">
              <Avatar profile={preview} size="xl" presence="online" />
              <div>
                <div className="onboarding-preview-name">{preview.name}</div>
                <div className="onboarding-preview-handle">@{effectiveHandle || "player"}</div>
                <div className="onboarding-preview-status">
                  <span className="live-dot" /> Ready to mash
                </div>
              </div>
            </div>
            <div className="field">
              <label className="label" htmlFor="ob-name">
                Display name
              </label>
              <input
                id="ob-name"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Maya"
                maxLength={28}
                autoFocus
              />
            </div>
            {isRemoteServer && (
              <div className="field">
                <label className="label" htmlFor="ob-password-main">
                  Network password
                </label>
                <input
                  id="ob-password-main"
                  className="input"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters to sign back in later"
                  autoComplete="new-password"
                  maxLength={256}
                />
                <div className="hint">Required on the shared server so only you can sign in to your profile.</div>
              </div>
            )}
            <details className="onboarding-more">
              <summary>{isRemoteServer ? "Customize handle and avatar" : "Customize handle, password, and avatar"}</summary>
              <div className="onboarding-more-body">
                <div className="field">
                  <label className="label" htmlFor="ob-handle">
                    Handle
                  </label>
                  <div className="input-wrap">
                    <span style={{ position: "absolute", left: 13, color: "var(--muted-2)", fontSize: 14 }}>@</span>
                    <input
                      id="ob-handle"
                      className="input"
                      style={{ paddingLeft: 28 }}
                      value={handleTouched ? handle : effectiveHandle}
                      onChange={(e) => {
                        setHandleTouched(true);
                        setHandle(e.target.value.replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().slice(0, 18));
                      }}
                      placeholder="yourhandle"
                      maxLength={18}
                    />
                  </div>
                </div>
                {!isRemoteServer && (
                  <div className="field">
                    <label className="label" htmlFor="ob-password">
                      Network password (optional)
                    </label>
                    <input
                      id="ob-password"
                      className="input"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 8 characters to sign in from another PC"
                      autoComplete="new-password"
                      maxLength={256}
                    />
                    <div className="hint">Only needed if you want to sign in from another PC. You can set it later in Settings.</div>
                  </div>
                )}
                <div className="field">
                  <span className="label">Avatar</span>
                  <div className="avatar-picker-row">
                    <div className="color-picker">
                      {AVATAR_COLORS.map((c) => (
                        <button
                          type="button"
                          key={c}
                          className={classNames("color-swatch", color === c && "active")}
                          style={{ background: c }}
                          onClick={() => setColor(c)}
                          aria-label={`Pick color ${c}`}
                        >
                          {color === c && <Check size={13} />}
                        </button>
                      ))}
                    </div>
                    <div className="emoji-picker">
                      {AVATAR_EMOJIS.map((e) => (
                        <button
                          type="button"
                          key={e}
                          className={classNames("emoji-swatch", emoji === e && "active")}
                          onClick={() => setEmoji(e)}
                          aria-label={`Pick avatar ${e}`}
                        >
                          {e}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </details>
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary btn-lg btn-wide" type="submit" disabled={busy}>
              {busy ? <span className="btn-spinner" /> : <Gamepad2 size={18} />}
              {busy ? "Setting things up…" : "Enter MashForge"}
              {!busy && <ArrowRight size={17} />}
            </button>
            {!isRemoteServer && (
              <button className="btn btn-secondary btn-lg btn-wide" type="button" onClick={quickStart} disabled={busy}>
                {busy ? <span className="btn-spinner" /> : <Zap size={18} />}
                One-click start with a random profile
              </button>
            )}
          </form>
          {existingProfiles.length > 0 && (
            <div className="onboarding-existing">
              <div className="onboarding-existing-title">
                <Users size={14} /> Profiles on this server
              </div>
              {isRemoteServer ? (
                <div className="muted small" style={{ padding: "4px 2px" }}>
                  {existingProfiles.slice(0, 6).map((p) => p.name).join(", ")}. Sign in below with your password, or create a new profile.
                </div>
              ) : (
                <div className="onboarding-existing-list">
                  {existingProfiles.slice(0, 6).map((p) => (
                    <button
                      key={p.id}
                      className="onboarding-existing-item"
                      onClick={async () => {
                        setBusy(true);
                        setError(null);
                        try {
                          await switchProfile(p.id);
                          navigate(from, { replace: true });
                        } catch (err) {
                          setError(err instanceof Error ? err.message : "Could not switch profile.");
                        } finally {
                          setBusy(false);
                        }
                      }}
                      disabled={busy}
                    >
                      <Avatar profile={p} size="sm" />
                      <span>{p.name}</span>
                      <ArrowRight size={13} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="onboarding-signin">
            <button type="button" className="onboarding-link" onClick={() => setShowSignIn((v) => !v)}>
              {showSignIn ? "Hide sign in" : "Already have a profile? Sign in"}
            </button>
            {showSignIn && (
              <form className="onboarding-signin-form" onSubmit={signIn}>
                <div className="field">
                  <label className="label" htmlFor="ob-login-handle">
                    Handle
                  </label>
                  <input
                    id="ob-login-handle"
                    className="input"
                    value={loginHandle}
                    onChange={(e) => setLoginHandle(e.target.value)}
                    placeholder="yourhandle"
                    autoComplete="username"
                    maxLength={20}
                  />
                </div>
                <div className="field">
                  <label className="label" htmlFor="ob-login-password">
                    Password
                  </label>
                  <input
                    id="ob-login-password"
                    className="input"
                    type="password"
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    autoComplete="current-password"
                    maxLength={256}
                  />
                </div>
                {signInError && <div className="form-error">{signInError}</div>}
                <button className="btn btn-secondary btn-wide" type="submit" disabled={busy}>
                  {busy ? <span className="btn-spinner" /> : <ShieldCheck size={16} />} Sign in
                </button>
              </form>
            )}
          </div>
          <div className="onboarding-legal">
            <ShieldCheck size={14} />
            <span>Your profile and data stay on your MashForge server. Built-in Arena sessions are playable previews.</span>
          </div>
        </section>
      </div>
    </div>
  );
}
