// backend/Route/eventRoutes.js
import express from "express";
import {
  // Events CRUD
  createEvent,
  viewEvent,
  viewAllEvents,
  editEvent,
  deleteEvent,

  // Certificates / attendance
  generateCertificate,
  markAttendance,
  unmarkAttendance,
  updateAttendance,

  // Listings
  getPastEvents,
  getUpcomingEvents,

  // Gallery
  listEventGallery,
  uploadEventPhotos,
  deleteEventPhoto,

  // Recommendations
  getRecommendedEvents,
  recommendEventsZeroShot,

  // Registration
  registerForEvent,
  unregisterFromEvent,
} from "../Controller/eventController.js";
import { isAuthenticated } from "../Middleware/auth.js";
import { isAdmin } from "../Middleware/adminAuth.js";
import upload from "../Middleware/multer.js";

const router = express.Router();

/* -------- specific, non-:id routes first -------- */
router.get("/past", isAuthenticated, getPastEvents);
router.get("/upcoming", getUpcomingEvents);
router.get("/all", viewAllEvents);

// personalized recs (db-driven)
router.get("/recommended", isAuthenticated, getRecommendedEvents);

// Zero-shot recs (HF) 
router.post("/recommend-zero-shot", recommendEventsZeroShot);

// create must be before /:id only if you also had GET /create; here it’s POST so order is ok
router.post("/create", isAuthenticated, isAdmin, upload.single("image"), createEvent);

/* -------- routes that include :id -------- */
router.get("/:id", viewEvent);
router
  .route("/:id")
  .put(isAuthenticated, isAdmin, editEvent)
  .delete(isAuthenticated, isAdmin, deleteEvent);

// registration
router.post("/:id/register", isAuthenticated, registerForEvent);
router.post("/:id/unregister", isAuthenticated, unregisterFromEvent);

// certificate
router.get("/:id/certificate", isAuthenticated, generateCertificate);

// attendance (admin only)
router.post("/:id/mark-attendance", isAuthenticated, isAdmin, markAttendance);
router.post("/:id/unmark-attendance", isAuthenticated, isAdmin, unmarkAttendance);
router.patch("/:id/attendance", isAuthenticated, isAdmin, updateAttendance);

// gallery
router.get("/:id/gallery", listEventGallery);
router.post(
  "/:id/gallery",
  isAuthenticated,
  isAdmin,
  upload.array("photos", 20),
  uploadEventPhotos
);
router.delete("/:id/gallery/:photoId", isAuthenticated, isAdmin, deleteEventPhoto);

export default router;
