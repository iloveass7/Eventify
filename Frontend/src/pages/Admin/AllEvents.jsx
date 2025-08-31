import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { API_BASE } from "../../config/api";
import { useTheme } from "../../components/ThemeContext";

const DEBUG = true;
const SKEW = 30 * 1000; // ±30s boundary tolerance to avoid flicker

const AllEvents = () => {
  const { isDarkMode } = useTheme();

  // 'all' | 'upcoming' | 'completed'
  const [tab, setTab] = useState("upcoming");
  const [showAll, setShowAll] = useState(false);

  const [eventsAll, setEventsAll] = useState([]);          // /all cache (raw)
  const [eventsUpcoming, setEventsUpcoming] = useState([]); // /upcoming cache (raw)
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  /* ---------------- helpers ---------------- */
  const log = (...args) => { if (DEBUG) console.log(...args); };
  const group = (title, cb, collapsed = false) => {
    if (!DEBUG) return cb();
    (collapsed ? console.groupCollapsed : console.group)(title);
    try { cb(); } finally { console.groupEnd(); }
  };

  const toTs = (d) => {
    const t = new Date(d).getTime();
    return Number.isFinite(t) ? t : 0;
  };

  // MongoDB ObjectId -> ms timestamp (fallback if createdAt missing)
  const objectIdToTs = (id) => {
    if (typeof id === "string" && /^[a-fA-F0-9]{24}$/.test(id)) {
      try {
        return parseInt(id.slice(0, 8), 16) * 1000;
      } catch {
        return 0;
      }
    }
    return 0;
  };

  // Posted timestamp: createdAt -> updatedAt -> ObjectId
  const getPostedTs = (e) =>
    toTs(e?.createdAt) || toTs(e?.updatedAt) || objectIdToTs(e?._id) || 0;

  // Event start/end timestamps (do NOT force end to equal start when missing;
  // we’ll handle “completed” with backend/status hints + endTime if present)
  const getStartTs = (e) => toTs(e?.startTime || e?.date || e?.createdAt) || 0;
  const getEndTsRaw = (e) => toTs(e?.endTime) || 0;

  // Sorters
  const sortByPostedNewest = (list) =>
    list.slice().sort((a, b) => getPostedTs(b) - getPostedTs(a));

  const sortByCompletedOldest = (list) => {
    const ts = (x) => (x._endTs || getEndTsRaw(x) || getStartTs(x));
    return list.slice().sort((a, b) => ts(a) - ts(b)); // ascending (oldest completed first)
  };

  // Derive robust flags for each event
  const deriveFlags = (e, now) => {
    const startTs = getStartTs(e);
    const endTsRaw = getEndTsRaw(e);
    const hasEnd = endTsRaw > 0 && (!startTs || endTsRaw >= startTs);
    const endTs = hasEnd ? endTsRaw : 0;

    const statusStr = String(e?.status || e?.state || "").toLowerCase();
    const liveBackend =
      e?.ongoing === true || e?.isLive === true || e?.live === true || statusStr === "live";

    const completedBackend =
      e?.isCompleted === true ||
      ["completed", "ended", "finished", "past", "closed", "cancelled"].includes(statusStr) ||
      e?.active === false || e?.isActive === false;

    // Time-based
    const timeOngoing =
      startTs > 0 && hasEnd && startTs <= (now + SKEW) && (now - SKEW) <= endTs;
    const isOngoing = !!(liveBackend || timeOngoing);

    const isCompleted = !!(completedBackend || (hasEnd && endTs < (now - SKEW)));

    // Start in future (or about to start)
    const isUpcoming = startTs >= (now - SKEW);

    return {
      _startTs: startTs,
      _endTs: endTs || null,
      _isOngoing: isOngoing && !isCompleted,
      _isCompleted: isCompleted,
      _isUpcoming: !isCompleted && isUpcoming,
      // debug fields
      _dbg_live_backend: liveBackend,
      _dbg_completed_backend: completedBackend,
      _dbg_hasEnd: hasEnd,
    };
  };

  // initial load: fetch /all and /upcoming once
  useEffect(() => {
    const fetchAll = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/event/all`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.message || "Failed to fetch events");
        setEventsAll(data.events || []);
      } catch (e) {
        setError(e.message || "Failed to connect to the server");
        setEventsAll([]);
      }
    };

    const fetchUpcoming = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/event/upcoming`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.message || "Failed to fetch events");
        setEventsUpcoming(data.events || []);
      } catch (e) {
        setError(e.message || "Failed to connect to the server");
        setEventsUpcoming([]);
      }
    };

    (async () => {
      setLoading(true);
      setError(null);
      await Promise.all([fetchAll(), fetchUpcoming()]);
      setLoading(false);
    })();
  }, []);

  // reset "Show more" when switching tabs
  useEffect(() => setShowAll(false), [tab]);

  /* --------------- derive list by tab ----------------- */
  const { listByTab, counts } = useMemo(() => {
    const now = Date.now();

    // Combine /all and /upcoming, unique by id to ensure we don't miss live items
    const byId = new Map();
    [...(eventsAll || []), ...(eventsUpcoming || [])].forEach((e) => {
      const id = e?._id || e?.id;
      if (!byId.has(id)) byId.set(id, e);
    });
    const combined = Array.from(byId.values());

    // Decorate with flags
    const flagged = combined.map((e) => ({ ...e, ...deriveFlags(e, now) }));

    // Debug visibility snapshot
    group("[AllEvents] Snapshot (flags)", () => {
      console.table(
        flagged.map((e) => ({
          id: e._id || e.id,
          name: e.name,
          live: e._isOngoing,
          upcoming: e._isUpcoming,
          completed: e._isCompleted,
          start: e.startTime,
          end: e.endTime,
          live_backend: e._dbg_live_backend,
          completed_backend: e._dbg_completed_backend,
          hasEnd: e._dbg_hasEnd,
        }))
      );
    }, true);

    let list = [];
    let counts = { total: flagged.length, upcoming: 0, live: 0, completed: 0 };

    // Count summary
    counts.upcoming = flagged.filter((e) => e._isUpcoming).length;
    counts.live = flagged.filter((e) => e._isOngoing).length;
    counts.completed = flagged.filter((e) => e._isCompleted).length;

    if (tab === "upcoming") {
      // Include LIVE or FUTURE (not completed)
      list = flagged
        .filter((e) => !e._isCompleted && (e._isOngoing || e._isUpcoming))
        .sort((a, b) => {
          if (a._isOngoing && !b._isOngoing) return -1;
          if (!a._isOngoing && b._isOngoing) return 1;
          return (a._startTs || 0) - (b._startTs || 0); // soonest first
        });

      group("[AllEvents] Upcoming tab → kept list", () => {
        console.table(
          list.map((e) => ({
            id: e._id || e.id,
            name: e.name,
            live: e._isOngoing,
            upcoming: e._isUpcoming,
            startTs: e._startTs,
            endTs: e._endTs,
          }))
        );
        const dropped = flagged.filter((e) => !list.includes(e));
        console.table(
          dropped.map((e) => ({
            id: e._id || e.id,
            name: e.name,
            reason: e._isCompleted ? "completed" : "not (live or future)",
            live: e._isOngoing,
            upcoming: e._isUpcoming,
            completed: e._isCompleted,
          }))
        );
      }, true);
    } else if (tab === "completed") {
      // Completed events (oldest completed first)
      list = flagged.filter((e) => e._isCompleted);
      list = sortByCompletedOldest(list);

      group("[AllEvents] Completed tab → kept list", () => {
        console.table(
          list.map((e) => ({
            id: e._id || e.id,
            name: e.name,
            completed: e._isCompleted,
            endTs: e._endTs || getEndTsRaw(e) || getStartTs(e),
          }))
        );
      }, true);
    } else {
      // 'all' -> strictly by posted time (newest first)
      list = sortByPostedNewest(eventsAll);

      group("[AllEvents] All tab → kept list", () => {
        console.table(
          list.map((e) => ({
            id: e._id || e.id,
            name: e.name,
            postedTs: getPostedTs(e),
          }))
        );
      }, true);
    }

    return { listByTab: list, counts };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, eventsAll, eventsUpcoming]);

  const eventsToShow = showAll ? listByTab : listByTab.slice(0, 4);
  const hasMoreEvents = listByTab.length > 4;

  const sortLabel =
    tab === "upcoming"
      ? "live first, then soonest"
      : tab === "completed"
      ? "oldest completed first"
      : "newest posted";

  /* ---------------- UI ---------------- */
  if (loading) {
    return (
      <div className={`flex justify-center items-center min-h-[40vh] ${isDarkMode ? "text-gray-300" : "text-gray-700"}`}>
        Loading events...
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex justify-center items-center min-h-[40vh]">
        <div className="text-center">
          <p className={`${isDarkMode ? "text-red-300" : "text-red-500"} text-lg mb-2`}>⚠️ {error}</p>
          <button
            onClick={() => (tab === "upcoming" ? (async () => {
              // re-fetch both because upcoming is derived from the union
              setLoading(true);
              await Promise.all([
                (async () => {
                  try {
                    const res = await fetch(`${API_BASE}/api/event/all`);
                    const data = await res.json();
                    if (!res.ok) throw new Error(data?.message || "Failed to fetch events");
                    setEventsAll(data.events || []);
                  } catch (e) {
                    setError(e.message || "Failed to connect to the server");
                    setEventsAll([]);
                  }
                })(),
                (async () => {
                  try {
                    const res = await fetch(`${API_BASE}/api/event/upcoming`);
                    const data = await res.json();
                    if (!res.ok) throw new Error(data?.message || "Failed to fetch events");
                    setEventsUpcoming(data.events || []);
                  } catch (e) {
                    setError(e.message || "Failed to connect to the server");
                    setEventsUpcoming([]);
                  }
                })(),
              ]);
              setLoading(false);
            })() : (async () => {
              setLoading(true);
              try {
                const res = await fetch(`${API_BASE}/api/event/all`);
                const data = await res.json();
                if (!res.ok) throw new Error(data?.message || "Failed to fetch events");
                setEventsAll(data.events || []);
              } catch (e) {
                setError(e.message || "Failed to connect to the server");
                setEventsAll([]);
              } finally {
                setLoading(false);
              }
            })())}
            className="bg-purple-700 text-white px-4 py-2 rounded hover:bg-purple-800 transition"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const formatDate = (dateString) =>
    !dateString
      ? "Date TBA"
      : new Date(dateString).toLocaleDateString("en-US", {
          year: "numeric",
          month: "long",
          day: "numeric",
        });

  return (
    // IMPORTANT: no background here -> avoids “inner card” look in dark mode
    <div className="p-6">
      {/* Filter (segmented) */}
      <div
        className={`mb-5 flex flex-wrap items-center gap-2 ${
          isDarkMode ? "text-gray-200" : "text-gray-800"
        }`}
      >
        {[
          { key: "upcoming", label: "Upcoming" },
          { key: "completed", label: "Completed" },
          { key: "all", label: "All" },
        ].map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-6 py-2 rounded-lg border text-lg font-semibold transition-colors ${
              tab === t.key
                ? "bg-purple-700 text-white border-purple-700"
                : isDarkMode
                ? "bg-gray-800 text-gray-200 border-gray-700 hover:bg-gray-700"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            {t.label}
          </button>
        ))}

        <div className="ml-auto text-lg opacity-80">
          {/* {DEBUG && (
            <span className="mr-3">
              total:{counts.total} • live:{counts.live} • upcoming:{counts.upcoming} • completed:{counts.completed}
            </span>
          )
          } */}
          Showing {listByTab.length} event{listByTab.length !== 1 ? "s" : ""}, {sortLabel}
        </div>
      </div>

      {/* List */}
      {eventsToShow.length === 0 ? (
        <div className="text-center py-8">
          <div className={`w-24 h-24 mx-auto mb-4 rounded-full flex items-center justify-center ${isDarkMode ? "bg-gray-800" : "bg-gray-200"}`}>
            <svg className={`${isDarkMode ? "text-gray-500" : "text-gray-400"} w-12 h-12`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path>
            </svg>
          </div>
          <h3 className={`text-xl font-semibold mb-2 ${isDarkMode ? "text-gray-100" : "text-gray-900"}`}>
            No events found
          </h3>
          <p className={`${isDarkMode ? "text-gray-400" : "text-gray-600"}`}>
            There are no events to show right now.
          </p>
        </div>
      ) : (
        eventsToShow.map((event) => (
          <div
            key={event._id || event.id}
            className={`rounded-lg px-6 my-4 py-6 border shadow-md hover:shadow-lg transition-all duration-300 ${
              isDarkMode
                ? "bg-gray-800 border-gray-700 shadow-black/20"
                : "bg-white border-gray-200"
            }`}
          >
            <div className="flex flex-col sm:flex-row gap-6">
              <img
                src={
                  event.image ||
                  "https://images.unsplash.com/photo-1533174072545-7a4b6ad7a6c3?auto=format&fit=crop&w=800&q=80"
                }
                alt={event.name || "Event"}
                className="w-full sm:w-48 h-48 object-cover rounded-lg"
              />

              <div className="flex flex-col justify-between w-full">
                <div>
                  <h3
                    className={`text-xl sm:text-2xl font-bold mb-3 break-words ${
                      isDarkMode ? "text-purple-300" : "text-purple-800"
                    }`}
                  >
                    {event.name || "Untitled Event"}
                  </h3>

                  <p className={`${isDarkMode ? "text-gray-300" : "text-gray-700"} mb-2 text-md`}>
                    <span className="font-semibold">Date:</span>{" "}
                    {formatDate(event.startTime || event.date)}
                  </p>

                  <p className={`${isDarkMode ? "text-gray-300" : "text-gray-700"} mb-2 text-md`}>
                    <span className="font-semibold">Location:</span>{" "}
                    {event.venue || "Location TBA"}
                  </p>

                  <p
                    className={`${isDarkMode ? "text-gray-200" : "text-gray-700"} text-lg mb-4 break-words`}
                    style={{
                      display: "-webkit-box",
                      WebkitBoxOrient: "vertical",
                      WebkitLineClamp: 3,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      wordBreak: "break-word",
                    }}
                  >
                    {event.description}
                  </p>
                </div>

                <div className="flex justify-end mt-4">
                  <Link
                    to={`/events/${event._id || event.id}`}
                    className="bg-purple-700 text-white px-6 py-2 font-semibold text-lg rounded hover:bg-purple-800 transition-colors duration-200"
                  >
                    View Details
                  </Link>
                </div>
              </div>
            </div>
          </div>
        ))
      )}

      {/* Show more / less */}
      {hasMoreEvents && (
        <div className="flex justify-center mt-6">
          {!showAll ? (
            <button
              onClick={() => setShowAll(true)}
              className="bg-purple-700 text-white px-8 py-3 rounded-lg font-semibold hover:bg-purple-800 transition-colors duration-200 shadow-md hover:shadow-lg"
            >
              Show More Events ({listByTab.length - 4} more)
            </button>
          ) : (
            <button
              onClick={() => setShowAll(false)}
              className={`px-8 py-3 rounded-lg font-semibold transition-colors duration-200 shadow-md hover:shadow-lg ${
                isDarkMode ? "bg-gray-700 text-white hover:bg-gray-600" : "bg-gray-600 text-white hover:bg-gray-700"
              }`}
            >
              Show Less
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default AllEvents;
