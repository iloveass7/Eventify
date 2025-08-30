// src/components/RecommendedEvents.jsx
import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Calendar, MapPin, Users, Clock, Brain, Sparkles, CheckCircle } from "lucide-react";
import { API_BASE } from "../config/api";
import { useTheme } from "../components/ThemeContext";

/* ---------------- helpers ---------------- */
const DEBUG = true;
const MIN_FINAL_SCORE = 0.90;

function log(...args) { if (DEBUG) console.log(...args); }
function group(title, cb, collapsed = false) {
  if (!DEBUG) return cb();
  (collapsed ? console.groupCollapsed : console.group)(title);
  try { cb(); } finally { console.groupEnd(); }
}
function safeParse(json) { try { return JSON.parse(json); } catch { return null; } }

function getPrefsFromLocalStorage() {
  const keys = ["auth_user", "user"];
  const seen = new Set();
  const out = [];
  for (const k of keys) {
    const raw = localStorage.getItem(k);
    if (!raw) continue;
    const obj = safeParse(raw);
    const arrs = [obj?.preferences, obj?.user?.preferences].filter(Boolean);
    for (const arr of arrs) {
      if (Array.isArray(arr)) {
        for (const s of arr) {
          const v = String(s || "").trim().toLowerCase();
          if (v && !seen.has(v)) { seen.add(v); out.push(v); }
        }
      }
    }
  }
  return out;
}

function normalizeTags(raw) {
  if (raw == null) return [];
  const clean = (s) =>
    String(s)
      .trim()
      .replace(/^#/, "")
      .replace(/^\[|\]$/g, "")
      .replace(/^"|"$/g, "")
      .trim()
      .toLowerCase();

  if (Array.isArray(raw)) return Array.from(new Set(raw.flatMap((x) => normalizeTags(x))));
  let s = String(raw).trim();
  if (/^\s*\[.*\]\s*$/.test(s)) {
    const parsed = safeParse(s);
    if (Array.isArray(parsed)) return Array.from(new Set(parsed.map(clean).filter(Boolean)));
    if (typeof parsed === "string") return [clean(parsed)].filter(Boolean);
  }
  return Array.from(new Set(s.split(/[,\s]+/).map(clean).filter(Boolean)));
}

const fmtDate = (d) =>
  d ? new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "Date TBA";
const fmtTime = (d) =>
  d ? new Date(d).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" }) : "—";

/* Pretty score table in console: rows=events, columns=prefs + final tag/score */
function printScoreMatrix(list, prefs) {
  const prefCols = Array.from(new Set((prefs || []).map((p) => String(p).toLowerCase())));
  const rows = list.map((e, i) => {
    const labelScores = e?.labelScores || {};
    const perPref = {};
    let bestLabel = "-";
    let bestScore = -Infinity;

    prefCols.forEach((p) => {
      const sc = Number(labelScores[p] || 0);
      perPref[p] = sc.toFixed(4);
      if (sc > bestScore) {
        bestScore = sc;
        bestLabel = p;
      }
    });

    const finalScore = Number((e._finalScore ?? e.score) || 0);
    return {
      rank: i + 1,
      event: e.name || "Untitled",
      ...perPref,
      finalTag: bestLabel,
      finalScore: finalScore.toFixed(4),
    };
  });

  group("[RecommendedEvents] Score matrix (per-preference columns)", () => {
    console.table(rows);
  });
}

/* ---------------- component ---------------- */
export default function RecommendedEvents() {
  const { isDarkMode } = useTheme();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [upcomingEvents, setUpcomingEvents] = useState([]);
  const [prefs, setPrefs] = useState(() => getPrefsFromLocalStorage());
  const [currentUser, setCurrentUser] = useState(null);
  const [registering, setRegistering] = useState({});
  const [recommendations, setRecommendations] = useState([]);

  const [currentSlide, setCurrentSlide] = useState(0);

  useEffect(() => {
    const onStorage = () => setPrefs(getPrefsFromLocalStorage());
    const onPrefsUpdated = () => setPrefs(getPrefsFromLocalStorage());
    window.addEventListener("storage", onStorage);
    window.addEventListener("prefs-updated", onPrefsUpdated);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("prefs-updated", onPrefsUpdated);
    };
  }, []);

  useEffect(() => {
    let ok = true;
    (async () => {
      setLoading(true);
      setError("");
      try {
        // user
        try {
          const ures = await fetch(`${API_BASE}/api/user/me`, { credentials: "include" });
          if (ures.ok) {
            const udata = await ures.json();
            if (udata?.success) setCurrentUser(udata.user);
          }
        } catch {}

        // upcoming events
        const eres = await fetch(`${API_BASE}/api/event/upcoming`);
        const edata = await eres.json();
        if (!eres.ok || !edata?.success) {
          throw new Error(edata?.message || `Failed to fetch events (${eres.status})`);
        }
        const events = Array.isArray(edata.events) ? edata.events : [];
        if (!ok) return;

        group("[RecommendedEvents] Upcoming events (raw)", () => {
          console.table(
            events.map((e) => ({
              _id: e._id,
              name: e.name,
              tags: Array.isArray(e.tags) ? e.tags.join(", ") : String(e.tags || ""),
            }))
          );
        }, true);

        group("[RecommendedEvents] Preferences (from localStorage)", () => {
          console.log(prefs);
        });

        setUpcomingEvents(events);

        // zero-shot request
        const body = { events, preferences: prefs, topK: 12, mode: "hybrid" };
        group("[RecommendedEvents] Request to /api/event/recommend-zero-shot", () => {
          console.dir(body);
        }, true);

        const rres = await fetch(`${API_BASE}/api/event/recommend-zero-shot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(body),
        });

        const rdata = await rres.json().catch(() => ({}));
        if (!rres.ok || !rdata?.success) {
          throw new Error(rdata?.message || `Recommender error (${rres.status})`);
        }

        const list = Array.isArray(rdata.recommendations) ? rdata.recommendations : [];

        // refined matrix
        printScoreMatrix(list, prefs);

        // compact summary
        group("[RecommendedEvents] Summary (rank / overlap / finalScore)", () => {
          console.table(
            list.map((e, idx) => ({
              rank: idx + 1,
              name: e.name,
              overlap: e._overlap ?? 0,
              finalScore: Number((e._finalScore ?? e.score) || 0).toFixed(4),
            }))
          );
        }, true);

        setRecommendations(list);
      } catch (e) {
        if (ok) {
          setError(e?.message || "Could not connect to the server.");
          setRecommendations([]);
          log("[RecommendedEvents] fetch/recommend error:", e);
        }
      } finally {
        if (ok) setLoading(false);
      }
    })();
    return () => { ok = false; };
  }, [prefs]);

  // threshold filter
  const filtered = useMemo(() => {
    const pass = recommendations.filter(
      (e) => (typeof e._finalScore === "number" ? e._finalScore : e.score || 0) >= MIN_FINAL_SCORE
    );
    group(`[RecommendedEvents] Applying MIN_FINAL_SCORE >= ${MIN_FINAL_SCORE}`, () => {
      console.table(
        pass.map((e, idx) => ({
          rank: idx + 1,
          name: e.name,
          finalScore: Number((e._finalScore ?? e.score) || 0).toFixed(4),
        }))
      );
    }, true);
    return pass;
  }, [recommendations]);

  // slider auto-advance
  useEffect(() => {
    if (filtered.length <= 1) return;
    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev === filtered.length - 1 ? 0 : prev + 1));
    }, 5000);
    return () => clearInterval(interval);
  }, [filtered.length]);

  // registration
  const isAdminish = currentUser?.role === "Admin" || currentUser?.role === "PrimeAdmin";
  const isUserRegistered = (event) =>
    currentUser &&
    Array.isArray(event.attendees) &&
    event.attendees.some((att) => (typeof att === "string" ? att : att?._id) === currentUser._id);

  const handleRegister = async (eventId) => {
    if (!currentUser) {
      navigate("/login");
      return;
    }
    if (isAdminish) {
      alert("Admins can’t register for events.");
      return;
    }
    setRegistering((p) => ({ ...p, [eventId]: true }));
    try {
      const token = localStorage.getItem("token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${API_BASE}/api/event/${eventId}/register`, {
        method: "POST",
        headers,
        credentials: "include",
      });
      const data = await res.json();
      if (data?.success) {
        setRecommendations((prev) =>
          prev.map((ev) =>
            ev._id === eventId ? { ...ev, attendees: [...(ev.attendees || []), currentUser._id] } : ev
          )
        );
      } else {
        if (res.status === 401 || res.status === 403) {
          alert("Please log in again to register for events");
          navigate("/login");
        } else {
          alert(data?.message || "Registration failed");
        }
      }
    } catch (err) {
      console.error("Error registering:", err);
      alert("Registration failed. Please try again.");
    } finally {
      setRegistering((p) => ({ ...p, [eventId]: false }));
    }
  };

  /* ---------------- UI ---------------- */
  if (loading) {
    return (
      <section className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-20 transition-colors duration-500 ${isDarkMode ? "bg-gray-900" : "bg-white"}`}>
        <div className="text-center mb-10">
          <h2 className="text-[3.2rem] font-bold mb-4">
            <span className={isDarkMode ? "text-gray-100" : "text-gray-900"}>AI-Powered</span>
            <span className="text-purple-600"> Recommendations</span>
          </h2>
          <div className="flex items-center justify-center gap-2 text-purple-600">
            <Brain className="w-5 h-5 animate-pulse" />
            <span className="text-lg">Analyzing your interests...</span>
          </div>
        </div>

        {/* Centered loader panel */}
        <div
          className={`relative rounded-2xl shadow-2xl transition-colors duration-500
            ${isDarkMode ? "bg-gradient-to-br from-gray-800 to-gray-700" : "bg-gradient-to-br from-purple-50 to-white"}
            flex items-center justify-center h-[420px] md:h-[600px]`}
        >
          <div className="text-center">
            <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-purple-600 mx-auto mb-4"></div>
            <p className={`text-lg ${isDarkMode ? "text-gray-300" : "text-gray-600"}`}>Curating personalized events for you...</p>
          </div>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-20 transition-colors duration-500 ${isDarkMode ? "bg-gray-900" : "bg-white"}`}>
        <div className="text-center mb-10">
          <h2 className="text-[3.2rem] font-bold mb-4">
            <span className={isDarkMode ? "text-gray-100" : "text-gray-900"}>Recommended</span>
            <span className="text-purple-600"> Events</span>
          </h2>
        </div>
        <div className="flex justify-center items-center h-96"><p className="text-red-500">{error}</p></div>
      </section>
    );
  }

  const noPrefs = !prefs.length;

  return (
    <section className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-20 transition-colors duration-500 ${isDarkMode ? "bg-gray-900" : "bg-white"}`}>
      <div className="text-center mb-10">
        <h2 className="text-[3.2rem] font-bold mb-4">
          <span className={isDarkMode ? "text-gray-100" : "text-gray-900"}>Recommended</span>
          <span className="text-purple-600"> Events</span>
        </h2>

        <div className="flex items-center justify-center gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-purple-600" />
            <span className={`text-lg ${isDarkMode ? "text-white" : "text-black"}`}>
              {noPrefs ? "No interests set yet" : (
                <>
                  Based on your interests:&nbsp;
                  <span className={`${isDarkMode ? "text-purple-300" : "text-purple-600"} text-lg font-semibold`}>
                    {prefs.join(", ")}
                  </span>
                </>
              )}
            </span>
          </div>

          <Link
            to="/interests"
            className={`px-4 py-2 rounded-full text-[0.9rem] font-semibold transition-all duration-300 ${isDarkMode ? "bg-gray-700 text-gray-300 hover:bg-gray-600" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
          >
            Modify
          </Link>
        </div>
      </div>

      {noPrefs ? (
        <div className="flex justify-center items-center h-full">
          <div className={`rounded-2xl border p-20 text-center max-w-screen ${isDarkMode ? "bg-gray-800 border-gray-700 text-gray-200" : "bg-white border-gray-200 text-gray-800"}`}>
            <p className="font-semibold mb-2 text-2xl">No recommendations yet</p>
            <p className="text-lg opacity-80">
              Set your interests on the <Link to="/interests" className="text-purple-600 underline">Interests</Link> page to get personalized suggestions.
            </p>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex justify-center items-center h-96">
          <p className="text-gray-600">No high-confidence matches yet. Try updating your interests.</p>
        </div>
      ) : (
        <div className={`relative h-[600px] overflow-hidden rounded-2xl shadow-2xl transition-colors duration-500 ${isDarkMode ? "bg-gradient-to-br from-gray-800 to-gray-700" : "bg-gradient-to-br from-purple-50 to-white"}`}>
          {/* Vertical slides */}
          <div className="h-full transition-transform duration-700 ease-in-out" style={{ transform: `translateY(-${currentSlide * 100}%)` }}>
            {filtered.map((event) => {
              const organizerName = event.organizer?.name || "Unknown";
              const registered = isUserRegistered(event);

              return (
                <div
                  key={event._id}
                  className={`h-full flex flex-col md:flex-row relative ${isDarkMode ? "bg-gray-800" : "bg-white"} overflow-y-auto md:overflow-hidden`}
                >
                  {/* Image */}
                  <div className="relative w-full md:w-2/5 h-56 md:h-full">
                    <img
                      src={event.image || "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&h=600&fit=crop"}
                      alt={event.name || "Event"}
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
                    {((event._finalScore ?? event.score) || 0) >= MIN_FINAL_SCORE && (
                      <div className="absolute top-4 left-4 bg-gradient-to-r from-purple-500 to-purple-600 text-white px-3 py-1 rounded-full text-xs font-medium flex items-center gap-1">
                        <Brain className="w-3 h-3" />
                        High Match
                      </div>
                    )}
                    <div className="absolute bottom-4 right-4 text-white text-sm">
                      <span className="opacity-90">by {organizerName}</span>
                    </div>
                  </div>

                  {/* Content */}
                  <div className={`p-8 flex flex-col justify-between w-full md:w-3/5 ${isDarkMode ? "bg-gradient-to-br from-gray-800 to-gray-700" : "bg-gradient-to-br from-white to-purple-50"}`}>
                    <div>
                      <div className="mb-2 flex items-center gap-2">
                        <h3 className={`text-3xl font-bold leading-tight ${isDarkMode ? "text-gray-100" : "text-gray-900"}`}>
                          {event.name || "Untitled Event"}
                        </h3>
                        <span className={`ml-2 text-xs px-2 py-1 rounded-full ${isDarkMode ? "bg-purple-900/40 text-purple-200" : "bg-purple-100 text-purple-800"}`}>
                          {Number((event._finalScore ?? event.score) || 0).toFixed(3)}
                        </span>
                      </div>

                      <p className={`text-lg mb-6 leading-relaxed ${isDarkMode ? "text-gray-300" : "text-gray-600"}`}>
                        {event.description || "No description provided."}
                      </p>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
                        <div className={`flex items-center gap-3 p-3 rounded-lg shadow-sm ${isDarkMode ? "bg-gray-700" : "bg-white"}`}>
                          <Calendar className="w-5 h-5 text-purple-600" />
                          <div>
                            <div className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>Date</div>
                            <div className={`font-semibold ${isDarkMode ? "text-gray-200" : "text-gray-900"}`}>{fmtDate(event.startTime)}</div>
                          </div>
                        </div>

                        <div className={`flex items-center gap-3 p-3 rounded-lg shadow-sm ${isDarkMode ? "bg-gray-700" : "bg-white"}`}>
                          <Clock className="w-5 h-5 text-purple-600" />
                          <div>
                            <div className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>Time</div>
                            <div className={`font-semibold ${isDarkMode ? "text-gray-200" : "text-gray-900"}`}>{fmtTime(event.startTime)}</div>
                          </div>
                        </div>

                        <div className={`flex items-center gap-3 p-3 rounded-lg shadow-sm sm:col-span-2 ${isDarkMode ? "bg-gray-700" : "bg-white"}`}>
                          <MapPin className="w-5 h-5 text-purple-600" />
                          <div>
                            <div className={`text-sm ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>Location</div>
                            <div className={`font-semibold ${isDarkMode ? "text-gray-200" : "text-gray-900"}`}>{event.venue || "Location TBA"}</div>
                          </div>
                        </div>
                      </div>

                      <div className={`flex items-center gap-3 p-3 rounded-xl shadow-sm mb-6 ${isDarkMode ? "bg-gray-700" : "bg-white"}`}>
                        <Users className="w-5 h-5 text-purple-600" />
                        <div>
                          <div className={`text-sm font-medium ${isDarkMode ? "text-gray-400" : "text-gray-500"}`}>Attendees</div>
                          <div className={`text-lg font-bold ${isDarkMode ? "text-gray-200" : "text-gray-900"}`}>
                            {Array.isArray(event.attendees) ? event.attendees.length : 0}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2 mb-6">
                        {normalizeTags(event.tags).map((t, idx) => (
                          <span
                            key={`${t}-${idx}`}
                            className={`px-3 py-1 rounded-full text-sm font-medium ${isDarkMode ? "bg-purple-800 text-purple-200" : "bg-purple-100 text-purple-700"}`}
                          >
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>

                    <div className="flex gap-3">
                      {isAdminish ? (
                        <div className={`flex-1 px-6 py-3 rounded-2xl text-center font-semibold border ${isDarkMode ? "bg-red-900/50 text-red-200 border-red-700" : "bg-red-100 text-red-700 border-red-200"}`}>
                          Admins can’t register for events.
                        </div>
                      ) : isUserRegistered(event) ? (
                        <div className="flex items-center gap-3 bg-green-100 text-green-800 px-6 py-3 rounded-2xl flex-1 shadow-sm">
                          <CheckCircle className="w-5 h-5" />
                          <span className="font-semibold text-base">Registered</span>
                        </div>
                      ) : (
                        <button
                          onClick={() => handleRegister(event._id)}
                          disabled={registering[event._id]}
                          className="bg-purple-600 text-white px-8 py-3 rounded-full hover:bg-purple-700 transition-all duration-300 text-lg font-medium flex-1 shadow-lg hover:shadow-xl text-center disabled:opacity-60"
                        >
                          {registering[event._id] ? "Processing..." : "Register Now!"}
                        </button>
                      )}
                      <Link
                        to={`/events/${event._id}`}
                        className={`px-6 py-3 rounded-full border-2 border-purple-600 font-medium transition-all duration-300 text-center ${isDarkMode ? "bg-gray-800 text-purple-400 hover:bg-purple-600 hover:text-white" : "bg-white text-purple-600 hover:bg-purple-600 hover:text-white"}`}
                      >
                        View Details
                      </Link>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Dots navigation */}
          <div className="absolute right-6 top-1/2 -translate-y-1/2 flex flex-col gap-3">
            {filtered.map((_, index) => (
              <button
                key={index}
                onClick={() => setCurrentSlide(index)}
                className={`w-4 h-4 rounded-full transition-all duration-300 ${
                  currentSlide === index
                    ? "bg-purple-600 scale-125 shadow-lg"
                    : isDarkMode
                    ? "bg-purple-400 hover:bg-purple-300"
                    : "bg-purple-200 hover:bg-purple-300"
                }`}
                aria-label={`Go to event ${index + 1}`}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
