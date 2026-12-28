import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Check,
  MessageCircle,
  RadioTower,
  Search,
  Send,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { apiClient } from "../lib/api";
import { useApp } from "../state/AppContext";
import { Avatar } from "../components/Brand";
import { EmptyState } from "../components/EmptyState";
import { classNames, timeAgo } from "../lib/format";
import type { PlayerSearchResult } from "../../shared/types";

export function Friends() {
  const navigate = useNavigate();
  const {
    profile,
    friends,
    requests,
    suggestions,
    refreshFriends,
    dmThreads,
    dmUnread,
    activeDmFriendId,
    setActiveDmFriendId,
    loadDm,
    sendDm,
    activeLobby,
    toast,
  } = useApp();
  const [search, setSearch] = useState("");
  const [addHandle, setAddHandle] = useState("");
  const [searchResults, setSearchResults] = useState<PlayerSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refreshFriends();
  }, [refreshFriends]);

  useEffect(() => {
    const q = addHandle.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.searchPlayers(q);
        if (!cancelled) setSearchResults(res.players || []);
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [addHandle]);

  useEffect(() => {
    if (activeDmFriendId) void loadDm(activeDmFriendId);
  }, [activeDmFriendId, loadDm]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [activeDmFriendId, dmThreads[activeDmFriendId || ""]?.length]);

  const activeFriend = useMemo(() => friends.find((f) => f.profile.id === activeDmFriendId) || null, [activeDmFriendId, friends]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? friends.filter((f) => `${f.profile.name} ${f.profile.handle}`.toLowerCase().includes(q)) : friends;
    return [...list].sort((a, b) => Number(b.online) - Number(a.online) || a.profile.name.localeCompare(b.profile.name));
  }, [friends, search]);
  const onlineFriends = filtered.filter((f) => f.online);
  const offlineFriends = filtered.filter((f) => !f.online);
  const messages = activeDmFriendId ? dmThreads[activeDmFriendId] || [] : [];

  const requestFriend = async (identifier: string) => {
    setAdding(true);
    try {
      const res = await apiClient.friendRequest(identifier);
      setAddHandle("");
      setSearchResults([]);
      await refreshFriends();
      const targetName = res.target?.profile.name || identifier;
      if (res.friend) toast({ kind: "success", title: `You and ${res.friend.profile.name} are now friends` });
      else toast({ kind: "success", title: "Friend request sent", text: `Waiting for ${targetName} to accept.` });
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (/already friends/i.test(message)) {
        toast({ kind: "info", title: "Already friends", text: message || `You and ${identifier} are already friends.` });
      } else {
        toast({ kind: "error", title: "Could not send request", text: message || undefined });
      }
    } finally {
      setAdding(false);
    }
  };

  const addFriend = async (e: React.FormEvent) => {
    e.preventDefault();
    const identifier = addHandle.trim();
    if (!identifier) return;
    await requestFriend(identifier);
  };

  const respond = async (id: string, accept: boolean) => {
    setBusyId(id);
    try {
      if (accept) {
        const res = await apiClient.acceptFriend(id);
        toast({ kind: "success", title: `You and ${res.friend.profile.name} are now friends` });
      } else {
        await apiClient.declineFriend(id);
      }
      await refreshFriends();
    } catch (err) {
      toast({ kind: "error", title: "Could not update request", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const removeFriend = async (friendId: string, name: string) => {
    setBusyId(friendId);
    try {
      await apiClient.removeFriend(friendId);
      if (activeDmFriendId === friendId) setActiveDmFriendId(null);
      await refreshFriends();
      toast({ kind: "success", title: `Removed ${name}` });
    } catch (err) {
      toast({ kind: "error", title: "Could not remove friend", text: err instanceof Error ? err.message : undefined });
    } finally {
      setBusyId(null);
    }
  };

  const inviteToLobby = async (friendId: string, name: string) => {
    if (!activeLobby) return;
    try {
      await apiClient.inviteToLobby(activeLobby.id, friendId);
      toast({ kind: "success", title: `Invite sent to ${name}`, text: `They'll get a link to ${activeLobby.name}.` });
    } catch (err) {
      toast({ kind: "error", title: "Could not send invite", text: err instanceof Error ? err.message : undefined });
    }
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = message.trim();
    if (!text || !activeDmFriendId || sending) return;
    setSending(true);
    setMessage("");
    try {
      await sendDm(activeDmFriendId, text);
    } catch (err) {
      setMessage(text);
      toast({ kind: "error", title: "Message not sent", text: err instanceof Error ? err.message : undefined });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="page friends-page fade-in">
      <div className="page-head">
        <div className="page-head-left">
          <h1 className="page-title">
            Friends
            <span className="pill pill-green" style={{ fontSize: 12, height: 26 }}>
              <span className="live-dot" /> {friends.filter((f) => f.online).length} online
            </span>
          </h1>
          <p className="page-sub">Add friends by handle, friend code, or name, see who's online, invite them to your lobby, and message them directly.</p>
        </div>
        <form className="friends-add-form" onSubmit={addFriend}>
          <div className="input-wrap">
            <UserPlus size={16} />
            <input
              className="input"
              value={addHandle}
              onChange={(e) => setAddHandle(e.target.value)}
              placeholder="Handle, friend code, or name (e.g. maya or MASHFORGE-XXXX)"
              aria-label="Add friend by handle, friend code, or name"
            />
          </div>
          <button className="btn btn-primary" type="submit" disabled={adding || !addHandle.trim()}>
            {adding ? <span className="btn-spinner" /> : <UserPlus size={16} />} Add friend
          </button>
        </form>
      </div>

      {requests.length > 0 && (
        <section className="panel friend-requests-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <UserCheck size={18} /> Friend requests
              <span className="pill pill-blue">{requests.length}</span>
            </h2>
          </div>
          <div className="friend-requests-list">
            {requests.map((r) => (
              <div className="friend-request-row" key={r.id}>
                <Avatar profile={r.from} size="md" />
                <div className="grow">
                  <div className="friend-request-name">{r.from.name}</div>
                  <div className="muted small">
                    @{r.from.handle} · {timeAgo(r.createdAt)}
                  </div>
                </div>
                <button className="btn btn-primary btn-sm" onClick={() => void respond(r.id, true)} disabled={busyId === r.id}>
                  <Check size={14} /> Accept
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => void respond(r.id, false)} disabled={busyId === r.id}>
                  <X size={14} /> Decline
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="friends-layout">
        <aside className="panel friends-list-panel">
          <div className="input-wrap" style={{ marginBottom: 12 }}>
            <Search size={15} />
            <input
              className="input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search friends…"
              aria-label="Search friends"
            />
          </div>
          {friends.length === 0 ? (
            <div className="friends-empty-list">
              <Users size={26} />
              <strong>No friends yet</strong>
              <span className="muted small">Add someone by handle above, or accept a request.</span>
            </div>
          ) : (
            <>
              <div className="friends-group-title">
                Online <span>{onlineFriends.length}</span>
              </div>
              {onlineFriends.length === 0 && <div className="muted small" style={{ padding: "4px 8px 10px" }}>No one online right now.</div>}
              {onlineFriends.map((f) => (
                <FriendRow
                  key={f.profile.id}
                  friend={f}
                  active={activeDmFriendId === f.profile.id}
                  unread={dmUnread[f.profile.id] || 0}
                  hasLobby={Boolean(activeLobby)}
                  onSelect={() => setActiveDmFriendId(f.profile.id)}
                  onInvite={() => void inviteToLobby(f.profile.id, f.profile.name)}
                />
              ))}
              <div className="friends-group-title" style={{ marginTop: 10 }}>
                Offline <span>{offlineFriends.length}</span>
              </div>
              {offlineFriends.map((f) => (
                <FriendRow
                  key={f.profile.id}
                  friend={f}
                  active={activeDmFriendId === f.profile.id}
                  unread={dmUnread[f.profile.id] || 0}
                  hasLobby={false}
                  onSelect={() => setActiveDmFriendId(f.profile.id)}
                />
              ))}
            </>
          )}
          {addHandle.trim() && (
            <>
              <div className="friends-group-title" style={{ marginTop: 16 }}>
                Search results {searching ? "…" : ""}
              </div>
              {!searching && searchResults.length === 0 && (
                <div className="muted small" style={{ padding: "4px 8px 10px" }}>
                  No players found on this server. Make sure you're both connected to the same MashForge server.
                </div>
              )}
              {searchResults.map((p) => (
                <div className="friend-suggestion-row" key={p.id}>
                  <Avatar profile={p} size="sm" />
                  <div className="grow">
                    <div className="friend-suggestion-name">{p.name}</div>
                    <div className="muted small">@{p.handle}{p.friendCode ? ` · ${p.friendCode}` : ""}</div>
                  </div>
                  {p.relation === "friend" ? (
                    <span className="pill pill-green">Friends</span>
                  ) : p.relation === "pending" ? (
                    <span className="pill pill-gold">Pending</span>
                  ) : (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => void requestFriend(p.handle)}
                      disabled={adding}
                    >
                      <UserPlus size={13} /> Add
                    </button>
                  )}
                </div>
              ))}
            </>
          )}
          {!addHandle.trim() && suggestions.length === 0 && friends.length === 0 && (
            <div className="muted small" style={{ padding: "12px 8px 4px" }}>
              No other players on this server yet. Make sure you're both connected to the same MashForge server.
            </div>
          )}
          {suggestions.length > 0 && (
            <>
              <div className="friends-group-title" style={{ marginTop: 16 }}>
                People you may know
              </div>
              {suggestions.slice(0, 4).map((p) => (
                <div className="friend-suggestion-row" key={p.id}>
                  <Avatar profile={p} size="sm" />
                  <div className="grow">
                    <div className="friend-suggestion-name">{p.name}</div>
                    <div className="muted small">@{p.handle}</div>
                  </div>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      try {
                        await apiClient.friendRequest(p.handle);
                        await refreshFriends();
                        toast({ kind: "success", title: `Friend request sent to ${p.name}` });
                      } catch (err) {
                        toast({ kind: "error", title: "Could not add friend", text: err instanceof Error ? err.message : undefined });
                      }
                    }}
                  >
                    <UserPlus size={13} /> Add
                  </button>
                </div>
              ))}
            </>
          )}
        </aside>

        <section className="panel friends-chat-panel">
          {!activeFriend ? (
            <EmptyState
              icon={<MessageCircle size={36} />}
              title="Pick a friend to chat"
              text="Select someone from your friends list to open a direct message thread. Messages are delivered instantly while MashForge is open."
            />
          ) : (
            <>
              <div className="friends-chat-head">
                <Avatar profile={activeFriend.profile} size="lg" presence={activeFriend.online ? "online" : "offline"} />
                <div className="grow">
                  <div className="friends-chat-name">{activeFriend.profile.name}</div>
                  <div className="muted small">
                    @{activeFriend.profile.handle} · {activeFriend.online ? activeFriend.status || "Online" : "Offline"}
                    {activeFriend.inLobby ? " · in a lobby" : ""}
                  </div>
                </div>
                {activeLobby && (
                  <button className="btn btn-secondary btn-sm" onClick={() => void inviteToLobby(activeFriend.profile.id, activeFriend.profile.name)}>
                    <RadioTower size={14} /> Invite to lobby
                  </button>
                )}
                <button
                  className="btn btn-ghost btn-sm btn-icon"
                  onClick={() => void removeFriend(activeFriend.profile.id, activeFriend.profile.name)}
                  title="Remove friend"
                  aria-label={`Remove ${activeFriend.profile.name}`}
                  disabled={busyId === activeFriend.profile.id}
                >
                  <UserMinus size={15} />
                </button>
              </div>
              <div className="friends-chat-list">
                {messages.length === 0 && (
                  <div className="friends-chat-empty">
                    <MessageCircle size={22} />
                    <span>No messages yet. Say hi to {activeFriend.profile.name}!</span>
                  </div>
                )}
                {messages.map((m) => {
                  const own = m.fromId === profile?.id;
                  return (
                    <div key={m.id} className={classNames("dm-row", own && "own")}>
                      {!own && <Avatar profile={activeFriend.profile} size="sm" />}
                      <div className="dm-bubble">
                        <div className="dm-text">{m.text}</div>
                        <div className="dm-time">{timeAgo(m.createdAt)}</div>
                      </div>
                    </div>
                  );
                })}
                <div ref={chatEndRef} />
              </div>
              <form className="friends-chat-form" onSubmit={sendMessage}>
                <input
                  className="input"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={`Message ${activeFriend.profile.name}…`}
                  maxLength={500}
                  aria-label="Direct message"
                />
                <button className="btn btn-primary btn-icon" type="submit" disabled={!message.trim() || sending} aria-label="Send message">
                  {sending ? <span className="btn-spinner" /> : <Send size={16} />}
                </button>
              </form>
            </>
          )}
        </section>
      </div>

      {activeLobby && (
        <div className="friends-lobby-hint">
          <RadioTower size={15} />
          <span>
            You're in <strong>{activeLobby.name}</strong>. Use the invite button next to a friend to send them the lobby link.
          </span>
          <button className="btn btn-secondary btn-sm" onClick={() => navigate(`/net/lobby/${activeLobby.id}`)}>
            Back to lobby
          </button>
        </div>
      )}
    </div>
  );
}

function FriendRow({
  friend,
  active,
  unread,
  hasLobby,
  onSelect,
  onInvite,
}: {
  friend: { profile: { id: string; name: string; handle: string; avatarColor: string; avatarEmoji: string }; online: boolean; status: string; inLobby?: string | null };
  active: boolean;
  unread: number;
  hasLobby: boolean;
  onSelect: () => void;
  onInvite?: () => void;
}) {
  return (
    <div className={classNames("friend-row", active && "active")}>
      <button className="friend-row-main" onClick={onSelect}>
        <Avatar profile={friend.profile} size="md" presence={friend.online ? "online" : "offline"} />
        <span className="friend-row-info">
          <span className="friend-row-name">{friend.profile.name}</span>
          <span className="friend-row-status">
            {friend.online ? (friend.inLobby ? "In a lobby" : friend.status || "Online") : "Offline"}
          </span>
        </span>
        {unread > 0 && <span className="sidebar-count">{unread}</span>}
      </button>
      {hasLobby && friend.online && onInvite && (
        <button className="btn btn-ghost btn-sm btn-icon" onClick={onInvite} title="Invite to lobby" aria-label={`Invite ${friend.profile.name} to lobby`}>
          <RadioTower size={15} />
        </button>
      )}
    </div>
  );
}
