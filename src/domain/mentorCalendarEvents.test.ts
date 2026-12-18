import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");

describe("SGI 2.0 — Mentor Calendar Events & Custom Portal Types", () => {
  it("enforces RLS, least-privilege grants, ownership checks, and notifications in migration 0035", () => {
    const sqlPath = path.join(
      ROOT,
      "supabase/migrations/202612060035_mentor_calendar_events.sql"
    );
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.custom_portal_types");
    expect(sql).toContain("ALTER TABLE public.custom_portal_types ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain(
      "REVOKE ALL ON TABLE public.custom_portal_types FROM PUBLIC, anon, authenticated"
    );
    expect(sql).toContain(
      "GRANT SELECT ON TABLE public.custom_portal_types TO authenticated"
    );
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.save_custom_portal_type");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.delete_custom_portal_type");
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.save_custom_portal_type(text, text, text)"
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.save_custom_portal_type(text, text, text)"
    );
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.delete_custom_portal_type(text, text)"
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.delete_custom_portal_type(text, text)"
    );

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.mentor_calendar_events");
    expect(sql).toContain("ALTER TABLE public.mentor_calendar_events ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain(
      "REVOKE ALL ON TABLE public.mentor_calendar_events FROM PUBLIC, anon, authenticated"
    );
    expect(sql).toContain(
      "GRANT SELECT ON TABLE public.mentor_calendar_events TO authenticated"
    );
    expect(sql).toContain("p.assigned_mentor_id = mentor_calendar_events.author_id");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.create_mentor_calendar_events");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.delete_mentor_calendar_event");
    expect(sql).toContain("SET search_path = pg_catalog, public, pg_temp");
    expect(sql).toContain("public.insert_deduped_notifications");
    expect(sql).toContain("'target_path', '/calendar'");
    expect(sql).toContain("CALENDAR_EVENT_CREATED");
    expect(sql).toContain("CALENDAR_EVENT_DELETED");
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.create_mentor_calendar_events(date[], text, text, text, text)"
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.create_mentor_calendar_events(date[], text, text, text, text)"
    );
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION public.delete_mentor_calendar_event(uuid)"
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION public.delete_mentor_calendar_event(uuid)"
    );
  });

  it("handles missing schema fallback cleanly and calls custom type and calendar RPCs in liveStudentPortalService", async () => {
    vi.resetModules();

    const mockOrder = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.mentor_calendar_events' in the schema cache",
      },
    });
    const mockOrder2 = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: "PGRST205",
        message: "Could not find the table 'public.mentor_calendar_events' in the schema cache",
      },
    });
    const mockFrom = vi.fn((table: string) => {
      if (table === "custom_portal_types") {
        return {
          select: () => ({
            eq: () => ({
              order: mockOrder,
            }),
          }),
        };
      }
      return {
        select: () => ({
          order: () => ({
            order: mockOrder2,
          }),
        }),
      };
    });
    const mockRpc = vi.fn(async (fn: string) => {
      if (fn === "save_custom_portal_type") {
        return {
          data: {
            id: "type-1",
            scope: "ANNOUNCEMENT",
            type_name: "Placement Drive",
            badge_color: "#0d9488",
          },
          error: null,
        };
      }
      if (fn === "delete_custom_portal_type") {
        return {
          data: { deleted_count: 1, type_name: "Placement Drive" },
          error: null,
        };
      }
      if (fn === "create_mentor_calendar_events") {
        return {
          data: {
            events: [
              {
                id: "ev-1",
                event_date: "2026-12-20",
                title: "Mock Viva",
                event_type: "Lab Viva",
                badge_color: "#f97316",
                description: "Lab check",
                author_id: "mentor-1",
                author_role: "mentor",
                created_at: "2026-12-18T10:00:00Z",
              },
            ],
            created_count: 1,
            notified_count: 4,
          },
          error: null,
        };
      }
      if (fn === "delete_mentor_calendar_event") {
        return { data: { deleted_id: "ev-1" }, error: null };
      }
      return { data: null, error: null };
    });

    vi.doMock("@/lib/supabase", () => ({
      getSupabaseClient: () => ({
        from: mockFrom,
        rpc: mockRpc,
      }),
    }));

    const svc = await import("@/services/liveStudentPortalService");
    expect(await svc.fetchLiveCustomPortalTypes("ANNOUNCEMENT")).toEqual({
      types: [],
      schemaAvailable: false,
    });
    expect(await svc.fetchLiveCalendarEventsForViewer()).toEqual({
      events: [],
      schemaAvailable: false,
    });

    const savedType = await svc.saveLiveCustomPortalTypeRpc({
      scope: "ANNOUNCEMENT",
      typeName: "Placement Drive",
      badgeColor: "#0d9488",
    });
    expect(savedType).toEqual({
      id: "type-1",
      scope: "ANNOUNCEMENT",
      type: "Placement Drive",
      color: "#0d9488",
    });

    const deletedType = await svc.deleteLiveCustomPortalTypeRpc({
      scope: "ANNOUNCEMENT",
      typeName: "Placement Drive",
    });
    expect(deletedType).toEqual({
      deletedCount: 1,
      typeName: "Placement Drive",
    });

    const createRes = await svc.createLiveMentorCalendarEventsRpc({
      dates: ["2026-12-20"],
      title: "Mock Viva",
      eventType: "Lab Viva",
      badgeColor: "#f97316",
      description: "Lab check",
    });
    expect(createRes.createdCount).toBe(1);
    expect(createRes.notifiedCount).toBe(4);
    expect(createRes.events[0]).toMatchObject({
      id: "ev-1",
      eventDate: "2026-12-20",
      eventType: "Lab Viva",
      badgeColor: "#f97316",
    });

    const delRes = await svc.deleteLiveMentorCalendarEventRpc("ev-1");
    expect(delRes).toEqual({ deletedId: "ev-1" });

    vi.doUnmock("@/lib/supabase");
  });

  it("removes hardcoded default types and wires type deletion in Announcements & Mentor Calendar", () => {
    const annSrc = fs.readFileSync(
      path.join(ROOT, "src/features/shared/AnnouncementManager.tsx"),
      "utf8"
    );
    expect(annSrc).not.toContain("const DEFAULT_TYPES");
    expect(annSrc).toContain("fetchLiveCustomPortalTypes(\"ANNOUNCEMENT\")");
    expect(annSrc).toContain("saveLiveCustomPortalTypeRpc");
    expect(annSrc).toContain("deleteLiveCustomPortalTypeRpc");
    expect(annSrc).toContain("handleDeleteAnnouncementType");

    const mentorCalSrc = fs.readFileSync(
      path.join(ROOT, "src/features/mentor/comms/MentorCalendarAnnouncementsPages.tsx"),
      "utf8"
    );
    expect(mentorCalSrc).not.toContain("DEFAULT_SAVED_TYPES");
    expect(mentorCalSrc).toContain("fetchLiveCustomPortalTypes(\"CALENDAR_EVENT\")");
    expect(mentorCalSrc).toContain("saveLiveCustomPortalTypeRpc");
    expect(mentorCalSrc).toContain("deleteLiveCustomPortalTypeRpc");
    expect(mentorCalSrc).toContain("handleDeleteEventType");
    expect(mentorCalSrc).toContain("fetchLiveCalendarEventsForViewer");
    expect(mentorCalSrc).toContain("createLiveMentorCalendarEventsRpc");
    expect(mentorCalSrc).toContain("deleteLiveMentorCalendarEventRpc");
    expect(mentorCalSrc).toContain("fetchLiveAnnouncementsForViewer");
    expect(mentorCalSrc).toContain("fetchLiveRoleLeapBundle");

    const studentCalSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/calendar/CalendarPage.tsx"),
      "utf8"
    );
    expect(studentCalSrc).toContain("fetchLiveCalendarEventsForViewer");
    expect(studentCalSrc).toContain("fetchLiveAnnouncementsForViewer");
    expect(studentCalSrc).toContain("fetchLiveStudentLeapBundle");
    expect(studentCalSrc).toContain("getEventColor");
  });
});
