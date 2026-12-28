import { useMemo, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Check, Gamepad2, RadioTower, ShieldCheck, Sparkles, Users, Zap } from "lucide-react";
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
  const from = (location.state as { from?: string } | null)?.from || "/discover";

  const effectiveHandle = useMemo(() => (handleTouched ? handleize(handle) : handleize(name || "player")), [handle, handleTouched, name]);
  const preview = useMemo(
    () => ({ name: name.trim() || "New player", avatarColor: color, avatarEmoji: emoji }),
    [color, emoji, name],
  );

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
    setBusy(true);
    setError(null);
    try {
      await createProfile({ name: clean, handle: effectiveHandle || handleize(clean), avatarColor: color, avatarEmoji: emoji, password: password.trim() || undefined });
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
      setError("Enter your handle and network password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login({ handle: loginHandle.trim().replace(/^@+/, ""), password: loginPassword, deviceName: "MashForge" });
      navigate(from, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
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
        <div className="onboarding-bg-tile t1" />
        <div className="onboarding-bg-tile t2" />
        <div className="onboarding-bg-tile t3" />
        <div className="onboarding-bg-tile t4" />
        <div className="onboarding-bg-shade" />
      </div>
      <div className="onboarding-top">
        <div className="onboarding-brand">
          <MashForgeMark size={34} />
          <MashForgeWordmark height={26} />
        </div>
        <span className="pill pill-glass">
          <span className="live-dot" /> MashForge Net is live
        </span>
      </div>
      <div className="onboarding-main">
        <section className="onboarding-hero">
          <div className="onboarding-eyebrow">
            <Sparkles size={14} /> Mashups and mods for the games you own
          </div>
          <h1>
            Create and play mashups with friends in <span className="grad">one click.</span>
          </h1>
          <p className="onboarding-lede">
            The all-in-one MashForge experience: discover mashups, press Play, hop into a MashForge Net lobby with up to 256
            players, and build something new with your AI coding agent.
          </p>
          <div className="onboarding-features">
            {LAUNCH_FEATURES.map((f, i) => {
              const Icon = i === 0 ? Zap : i === 1 ? RadioTower : Sparkles;
              return (
                <div className="onboarding-feature" key={f.title}>
                  <span className="onboarding-feature-icon">
                    <Icon size={17} />
                  </span>
                  <div>
                    <div className="onboarding-feature-title">{f.title}</div>
                    <div className="onboarding-feature-body">{f.body}</div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="onboarding-proof">
            <div>
              <strong>72+</strong>
              <span>launch-era mashups</span>
            </div>
            <div>
              <strong>256</strong>
              <span>players per lobby</span>
            </div>
            <div>
              <strong>$0</strong>
              <span>free for Windows</span>
            </div>
          </div>
        </section>
        <section className="onboarding-card">
          <div className="onboarding-card-head">
            <div className="onboarding-card-title">Make your MashForge profile</div>
            <div className="onboarding-card-sub">Local-first. No email, no password, no website detour.</div>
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
              <div className="hint">Required to sign in from another device. You can also set it later in Settings.</div>
            </div>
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
            {error && <div className="form-error">{error}</div>}
            <button className="btn btn-primary btn-lg btn-wide" type="submit" disabled={busy}>
              {busy ? <span className="btn-spinner" /> : <Gamepad2 size={18} />}
              {busy ? "Setting things up…" : "Enter MashForge"}
              {!busy && <ArrowRight size={17} />}
            </button>
            <button className="btn btn-ghost btn-wide" type="button" onClick={quickStart} disabled={busy}>
              Quick start with a random profile
            </button>
          </form>
          {profiles.length > 0 && (
            <div className="onboarding-existing">
              <div className="onboarding-existing-title">
                <Users size={14} /> Profiles on this PC
              </div>
              <div className="onboarding-existing-list">
                {profiles.slice(0, 6).map((p) => (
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
            </div>
          )}
          <form className="onboarding-existing" onSubmit={signIn}>
            <div className="onboarding-existing-title">
              <ShieldCheck size={14} /> Sign in with a network password
            </div>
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
            <button className="btn btn-secondary btn-wide" type="submit" disabled={busy}>
              {busy ? <span className="btn-spinner" /> : <ShieldCheck size={16} />} Sign in
            </button>
          </form>
          <div className="onboarding-legal">
            <ShieldCheck size={14} />
            <span>
              A clean-room recreation of launch-era Melty. Not affiliated with Stella Montis. Built-in MashForge Arena sessions are
              playable previews; real game patching is recipe-driven.
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
