// src/components/UpcomingEvents.jsx
// Same UI, improved functionality:
// - uses /api/event/all so LIVE items aren't missed
// - classifies ongoing/upcoming with a 30s skew
// - sorts: ongoing first, then earliest start
// - reclassifies every 30s without refetch
import React, { useState, useEffect, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Calendar,
  MapPin,
  Users,
  Clock,
  ChevronLeft,
  ChevronRight,
  CheckCircle,
} from "lucide-react";
import { API_BASE } from "../config/api";

const SKEW = 30 * 1000; // 30s tolerance to avoid boundary flicker
const ts = (v) => {
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : 0;
};

const UpcomingEvents = ({ isDarkMode }) => {
  const [currentSlide, setCurrentSlide] = useState(0);
  const [events, setEvents] = useState([]);
  const [sourceEvents, setSourceEvents] = useState([]); // normalized full list for reclassification
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [registering, setRegistering] = useState({});
  const navigate = useNavigate();

  // --- responsive flag: md+ uses sliding track, <md renders one slide at a time ---
  const mq = typeof window !== "undefined" ? window.matchMedia("(min-width: 768px)") : null;
  const [isMdUp, setIsMdUp] = useState(mq ? mq.matches : true);
  useEffect(() => {
    if (!mq) return;
    const handler = (e) => setIsMdUp(e.matches);
    mq.addEventListener?.("change", handler);
    return () => mq.removeEventListener?.("change", handler);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Helpers
  const parseJSONSafe = (str) => {
    try {
      return JSON.parse(str);
    } catch {
      return null;
    }
  };

  const normalizeTags = (raw) => {
    const cleanOne = (t) =>
      String(t ?? "")
        .trim()
        .replace(/^#/, "")
        .replace(/^"|"$/g, "")
        .toLowerCase();

    if (!raw) return [];
    if (Array.isArray(raw)) return raw.flatMap((item) => normalizeTags(item));

    let s = String(raw).trim();
    s = s.replace(/^#/, "");

    if (/^\s*\[.*\]\s*$/.test(s)) {
      const arr = parseJSONSafe(s);
      return Array.isArray(arr) ? arr.map(cleanOne).filter(Boolean) : [];
    }

    return s
      .split(/[,\s]+/)
      .map(cleanOne)
      .filter(Boolean);
  };

  // Add event tags to user preferences (server + localStorage + broadcast)
  const addEventTagsToUserPrefs = async (eventObj) => {
    if (!currentUser || !eventObj) return;

    const eventTags = normalizeTags(eventObj.tags);
    if (eventTags.length === 0) return;

    const currentPrefs = Array.isArray(currentUser.preferences)
      ? currentUser.preferences.map((s) => String(s).toLowerCase())
      : [];

    const toAdd = eventTags.filter((t) => !currentPrefs.includes(t));
    if (toAdd.length === 0) return;

    try {
      const token = localStorage.getItem("token");
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`${API_BASE}/api/user/me/preferences`, {
        method: "PATCH",
        credentials: "include",
        headers,
        body: JSON.stringify({ add: toAdd }),
      });
      const data = await res.json();

      if (!res.ok) {
        console.warn("[UpcomingEvents] Failed to add prefs:", data?.message);
        return;
      }

      // Use server echo if present, otherwise merge
      const finalPrefs = Array.isArray(data.preferences)
        ? data.preferences.map((s) => String(s).toLowerCase())
        : Array.from(new Set([...currentPrefs, ...toAdd]));

      // Update in-memory user
      setCurrentUser((prev) => (prev ? { ...prev, preferences: finalPrefs } : prev));

      // Update localStorage mirrors (auth_user, user)
      const keys = ["auth_user", "user"];
      for (const k of keys) {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          const obj = JSON.parse(raw);
          if (Array.isArray(obj?.preferences)) obj.preferences = finalPrefs;
          if (obj?.user && Array.isArray(obj.user.preferences)) obj.user.preferences = finalPrefs;
          localStorage.setItem(k, JSON.stringify(obj));
        } catch {
          // ignore malformed localStorage
        }
      }

      // Notify listeners immediately
      try {
        window.dispatchEvent(new CustomEvent("prefs:update", { detail: { preferences: finalPrefs } }));
      } catch {}
      // Fallback for components listening to "storage" only
      window.dispatchEvent(new Event("storage"));
    } catch (e) {
      console.warn("[UpcomingEvents] Error updating preferences after register:", e);
    }
  };

  // Build pool from normalized sourceEvents at "now"
  const buildPool = (src) => {
    const now = Date.now();
    const pool = (src || [])
      .map((e) => {
        const start = e._startTs;
        const end = e._endTs;
        const isOngoing = start > 0 && end > 0 && start <= (now + SKEW) && (now - SKEW) <= end;
        return { ...e, _isOngoing: isOngoing };
      })
      // keep ongoing or future (start >= now - SKEW)
      .filter((e) => e._isOngoing || (e._startTs >= now - SKEW));

    // Sort: ongoing first, then earliest start
    pool.sort((a, b) => {
      if (a._isOngoing && !b._isOngoing) return -1;
      if (!a._isOngoing && b._isOngoing) return 1;
      return (a._startTs || 0) - (b._startTs || 0);
    });

    return pool;
  };

  // Fetch ALL events once; normalize; then derive upcoming/ongoing pool
  useEffect(() => {
    const fetchData = async () => {
      try {
        const userRes = await fetch(`${API_BASE}/api/user/me`, {
          credentials: "include",
        });
        if (userRes.ok) {
          const userData = await userRes.json();
          if (userData.success) setCurrentUser(userData.user);
        }

        // IMPORTANT: use /all and derive pool locally so LIVE items aren't missed
        const eventsRes = await fetch(`${API_BASE}/api/event/all`);
        const eventsData = await eventsRes.json();

        if (eventsRes.ok && eventsData.success) {
          const raw = Array.isArray(eventsData.events) ? eventsData.events : [];

          // normalize times once
          const normalized = raw.map((e) => {
            const start = ts(e.startTime || e.time || e.date);
            const end = ts(e.endTime || e.startTime);
            return { ...e, _startTs: start, _endTs: end };
          });

          setSourceEvents(normalized);
          setEvents(buildPool(normalized));
        } else {
          setError(eventsData?.message || "Failed to load events");
          setEvents([]);
        }
      } catch (err) {
        console.error("Error fetching data:", err);
        setError("Failed to connect to server");
        setEvents([]);
      } finally {
        setLoading(false);
      }
    };

    setLoading(true);
    setError(null);
    fetchData();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Reclassify every 30s without refetch (so "Live now" flips automatically)
  useEffect(() => {
    if (!sourceEvents.length) return;
    const id = setInterval(() => {
      setEvents(buildPool(sourceEvents));
    }, 30_000);
    return () => clearInterval(id);
  }, [sourceEvents]);

  // Keep slide index valid if events array changes
  useEffect(() => {
    setCurrentSlide((prev) => (events.length ? Math.min(prev, events.length - 1) : 0));
  }, [events.length]);

  // Auto slide
  useEffect(() => {
    if (events.length === 0) return;
    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev === events.length - 1 ? 0 : prev + 1));
    }, 4000);
    return () => clearInterval(interval);
  }, [events]);

  const formatDate = (dateString) =>
    new Date(dateString).toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    });

  const formatTime = (dateString) =>
    new Date(dateString).toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });

  const isUserRegistered = (event) =>
    currentUser &&
    Array.isArray(event.attendees) &&
    event.attendees.some(
      (attendee) => attendee?._id === currentUser._id || attendee === currentUser._id
    );

  // Treat PrimeAdmin like Admin
  const isAdminish =
    currentUser?.role === "Admin" || currentUser?.role === "PrimeAdmin";

  const handleRegister = async (eventId) => {
    if (!currentUser) {
      navigate("/login");
      return;
    }

    // Admins/PrimeAdmins cannot register
    if (isAdminish) {
      alert("Admins can’t register for events.");
      return;
    }

    setRegistering((prev) => ({ ...prev, [eventId]: true }));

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

      if (data.success) {
        // Update attendees locally
        setEvents((prev) =>
          prev.map((ev) =>
            ev._id === eventId
              ? { ...ev, attendees: [...(ev.attendees || []), currentUser._id] }
              : ev
          )
        );

        // Also add this event's tags to user preferences
        const evObj = events.find((e) => e._id === eventId);
        if (evObj) {
          await addEventTagsToUserPrefs(evObj);
        }
      } else {
        if (res.status === 401 || res.status === 403) {
          alert("Please log in again to register for events");
          navigate("/login");
        } else {
          alert(data.message || "Registration failed");
        }
      }
    } catch (err) {
      console.error("Error registering:", err);
      alert("Registration failed. Please try again.");
    } finally {
      setRegistering((prev) => ({ ...prev, [eventId]: false }));
    }
  };

  const nextSlide = () => {
    if (events.length === 0) return;
    setCurrentSlide((prev) => (prev === events.length - 1 ? 0 : prev + 1));
  };

  const prevSlide = () => {
    if (events.length === 0) return;
    setCurrentSlide((prev) => (prev === 0 ? events.length - 1 : prev - 1));
  };

  if (loading) {
    return (
      <section
        className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-12 transition-colors duration-500 ${
          isDarkMode ? "bg-gray-900" : "bg-white"
        }`}
      >
        <h2 className="text-[3.2rem] font-bold mb-10 text-center mt-12">
          <span
            className={`transition-colors duration-500 ${
              isDarkMode ? "text-gray-100" : "text-gray-900"
            }`}
          >
            Upcoming{" "}
          </span>
          <span className="text-purple-600">Events</span>
        </h2>
        <div className="flex justify-center items-center h-96">
          <p className="text-gray-600">Loading events...</p>
        </div>
      </section>
    );
  }

  if (error && events.length === 0) {
    return (
      <section
        className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-12 transition-colors duration-500 ${
          isDarkMode ? "bg-gray-900" : "bg-white"
        }`}
      >
        <h2 className="text-[3.2rem] font-bold mb-10 text-center mt-12">
          <span
            className={`transition-colors duration-500 ${
              isDarkMode ? "text-gray-100" : "text-gray-900"
            }`}
          >
            Upcoming{" "}
          </span>
          <span className="text-purple-600">Events</span>
        </h2>
        <div className="flex justify-center items-center h-96">
          <p className="text-red-500">{error}</p>
        </div>
      </section>
    );
  }

  // --- slide renderer (used in both mobile and desktop modes) ---
  const renderSlide = (event) => {
    const registered = isUserRegistered(event);
    const registrationClosed = new Date().getTime() > ts(event.registrationDeadline);
    const isFull =
      typeof event.maxAttendees === "number" &&
      Array.isArray(event.attendees) &&
      event.attendees.length >= event.maxAttendees;

    return (
      <div
        key={event._id}
        className={`${
          isMdUp ? "min-w-full md:h-full" : "w-full"
        } h-auto flex flex-col md:flex-row relative md:overflow-hidden overflow-visible transition-colors duration-500 ${
          isDarkMode ? "bg-gray-800" : "bg-white"
        }`}
      >
        {/* Image */}
        <div className="relative w-full md:w-2/5 h-48 md:h-full">
          <img
            src={
              event.image ||
              "https://images.unsplash.com/photo-1514525253161-7a46d19cd819?w=800&h=600&fit=crop"
            }
            alt={event.name}
            className="h-full w-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />

          {/* Organizer */}
          <div className="absolute bottom-4 right-4 text-white text-sm">
            <span className="opacity-90">by {event.organizer?.name || "Unknown"}</span>
          </div>

          {/* Live badge */}
          {event._isOngoing && (
            <div className="absolute top-3 left-3">
              <span
                className={`px-3 py-1 rounded-full text-xs font-semibold ${
                  isDarkMode
                    ? "bg-green-900/40 text-green-200 border border-green-800"
                    : "bg-green-100 text-green-700"
                }`}
              >
                Live now
              </span>
            </div>
          )}
        </div>

        {/* Content */}
        <div
          className={`p-6 flex flex-col justify-between h-full w-full md:w-3/5 transition-colors duration-500 ${
            isDarkMode
              ? "bg-gradient-to-br from-gray-800 to-gray-700"
              : "bg-gradient-to-br from-white to-purple-50"
          }`}
        >
          <div className="flex-1 overflow-hidden ">
            <div className="mb-4">
              <h3
                className={`text-3xl font-bold leading-tight transition-colors duration-500 ${
                  isDarkMode ? "text-gray-100" : "text-gray-900"
                }`}
              >
                {event.name}
              </h3>
            </div>

            <p
              className={`text-lg mb-14 leading-relaxed transition-colors duration-500 line-clamp-3 ${
                isDarkMode ? "text-gray-300" : "text-gray-600"
              }`}
            >
              {event.description}
            </p>

            {/* Details */}
            <div className="grid grid-cols-1 text-lg sm:grid-cols-2 gap-4 mb-5">
              <div
                className={`flex items-center gap-3 p-3 rounded-xl shadow-sm transition-colors duration-500 ${
                  isDarkMode ? "bg-gray-700" : "bg-white"
                }`}
              >
                <Calendar className="w-5 h-5 text-purple-600" />
                <div>
                  <div
                    className={`text-sm font-medium transition-colors duration-500 ${
                      isDarkMode ? "text-gray-400" : "text-gray-500"
                    }`}
                  >
                    Date
                  </div>
                  <div
                    className={`font-bold text-sm transition-colors duration-500 ${
                      isDarkMode ? "text-gray-200" : "text-gray-900"
                    }`}
                  >
                    {event.startTime ? formatDate(event.startTime) : "Date TBA"}
                  </div>
                </div>
              </div>

              <div
                className={`flex items-center gap-3 p-3 rounded-xl shadow-sm transition-colors duration-500 ${
                  isDarkMode ? "bg-gray-700" : "bg-white"
                }`}
              >
                <Clock className="w-5 h-5 text-purple-600" />
                <div>
                  <div
                    className={`text-sm font-medium transition-colors duration-500 ${
                      isDarkMode ? "text-gray-400" : "text-gray-500"
                    }`}
                  >
                    Time
                  </div>
                  <div
                    className={`font-bold text-sm transition-colors duration-500 ${
                      isDarkMode ? "text-gray-200" : "text-gray-900"
                    }`}
                  >
                    {event.startTime ? formatTime(event.startTime) : "Time TBA"}
                  </div>
                </div>
              </div>

              <div
                className={`flex items-center gap-3 p-3 rounded-xl shadow-sm sm:col-span-2 transition-colors duration-500 ${
                  isDarkMode ? "bg-gray-700" : "bg-white"
                }`}
              >
                <MapPin className="w-5 h-5 text-purple-600" />
                <div>
                  <div
                    className={`text-sm font-medium transition-colors duration-500 ${
                      isDarkMode ? "text-gray-400" : "text-gray-500"
                    }`}
                  >
                    Location
                  </div>
                  <div
                    className={`font-bold text-sm transition-colors duration-500 ${
                      isDarkMode ? "text-gray-200" : "text-gray-900"
                    }`}
                  >
                    {event.venue || "Location TBA"}
                  </div>
                </div>
              </div>
            </div>

            {/* Attendees */}
            <div
              className={`flex items-center gap-3 p-3 rounded-xl shadow-sm mb-5 transition-colors duration-500 ${
                isDarkMode ? "bg-gray-700" : "bg-white"
              }`}
            >
              <Users className="w-5 h-5 text-purple-600" />
              <div>
                <div
                  className={`text-sm font-medium transition-colors duration-500 ${
                    isDarkMode ? "text-gray-400" : "text-gray-500"
                  }`}
                >
                  Attendees
                </div>
                <div
                  className={`text-lg font-bold transition-colors duration-500 ${
                    isDarkMode ? "text-gray-200" : "text-gray-900"
                  }`}
                >
                  {Array.isArray(event.attendees) ? event.attendees.length : 0}
                </div>
              </div>
            </div>

            {/* Tags */}
            <div className="flex flex-wrap gap-2 mb-5">
              {normalizeTags(event.tags)?.slice(0, 3).map((tag, idx) => (
                <span
                  key={idx}
                  className={`px-3 py-1 rounded-full text-sm font-medium transition-colors duration-300 ${
                    isDarkMode
                      ? "bg-purple-800 text-purple-200 hover:bg-purple-700"
                      : "bg-purple-100 text-purple-700 hover:bg-purple-200"
                  }`}
                >
                  {tag}
                </span>
              ))}
              {normalizeTags(event.tags)?.length > 3 && (
                <span
                  className={`px-3 py-1 rounded-full text-sm font-medium ${
                    isDarkMode
                      ? "bg-gray-700 text-gray-300"
                      : "bg-gray-100 text-gray-600"
                  }`}
                >
                  +{normalizeTags(event.tags).length - 3} more
                </span>
              )}
            </div>
          </div>

          {/* Action */}
          <div className="flex gap-4 mt-auto pt-4">
            {isAdminish ? (
              <div
                className={`flex-1 px-6 py-3 rounded-2xl text-center font-semibold border ${
                  isDarkMode
                    ? "bg-red-900/50 text-red-200 border-red-700"
                    : "bg-red-100 text-red-700 border-red-200"
                }`}
              >
                Admins can’t register for events.
              </div>
            ) : registered ? (
              <div className="flex items-center gap-3 bg-green-100 text-green-800 px-6 py-3 rounded-2xl flex-1 shadow-sm">
                <CheckCircle className="w-5 h-5" />
                <span className="font-semibold text-base">Registered</span>
              </div>
            ) : (
              <button
                onClick={() => handleRegister(event._id)}
                disabled={
                  registering[event._id] ||
                  isFull ||
                  registrationClosed
                }
                className={`px-8 py-3 rounded-2xl text-white text-lg font-semibold flex-1 transition-colors duration-300 disabled:opacity-50 disabled:cursor-not-allowed ${
                  isFull || registrationClosed
                    ? isDarkMode
                      ? "bg-gray-700"
                      : "bg-gray-400"
                    : "bg-purple-600 hover:bg-purple-700"
                }`}
              >
                {registering[event._id]
                  ? "Processing..."
                  : isFull
                  ? "Event Full"
                  : registrationClosed
                  ? "Registration Closed"
                  : "Register Now!"}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <section
      className={`px-4 sm:px-8 md:px-25 lg:px-27 pb-12 transition-colors duration-500 ${
        isDarkMode ? "bg-gray-900" : "bg-white"
      }`}
    >
      <h2 className="text-[3.2rem] font-bold mb-10 text-center mt-12">
        <span
          className={`transition-colors duration-500 ${
            isDarkMode ? "text-gray-100" : "text-gray-900"
          }`}
        >
          Upcoming{" "}
        </span>
        <span className="text-purple-600">Events</span>
      </h2>

      {events.length === 0 ? (
        <div className="flex justify-center items-center h-96">
          <p className="text-gray-600">No upcoming events found.</p>
        </div>
      ) : (
        <div
          className={`relative md:h-[600px] h-auto md:overflow-hidden overflow-visible rounded-2xl shadow-2xl transition-colors duration-500 ${
            isDarkMode
              ? "bg-gradient-to-br from-gray-800 to-gray-700"
              : "bg-gradient-to-br from-purple-50 to-white"
          }`}
        >
          {/* Navigation Arrows */}
          <button
            onClick={prevSlide}
            className={`absolute left-4 top-1/2 -translate-y-1/2 z-10 p-3 rounded-full shadow-lg transition-colors duration-300 ${
              isDarkMode
                ? "bg-gray-700/90 hover:bg-gray-600 text-purple-400"
                : "bg-white/90 hover:bg-white text-purple-600"
            }`}
            aria-label="Previous event"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>

          <button
            onClick={nextSlide}
            className={`absolute right-4 top-1/2 -translate-y-1/2 z-10 p-3 rounded-full shadow-lg transition-colors duration-300 ${
              isDarkMode
                ? "bg-gray-700/90 hover:bg-gray-600 text-purple-400"
                : "bg-white/90 hover:bg-white text-purple-600"
            }`}
            aria-label="Next event"
          >
            <ChevronRight className="w-6 h-6" />
          </button>

          {/* Slides */}
          {isMdUp ? (
            // Desktop/tablet: sliding track
            <div
              className="md:h-full h-auto flex transition-transform duration-700 ease-in-out"
              style={{ transform: `translateX(-${currentSlide * 100}%)` }}
            >
              {events.map((event) => renderSlide(event))}
            </div>
          ) : (
            // Mobile: render only the current slide (no horizontal translate)
            <div className="h-auto">
              {events.length > 0 && renderSlide(events[currentSlide])}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export default UpcomingEvents;
