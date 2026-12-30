import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSeatInviteToken } from "@/lib/seats/invitations";

type MockUser = {
  id: string;
  email: string;
  user_metadata?: Record<string, unknown>;
};

type MockDb = {
  companyId: string;
  seats: any[];
  seatInvitations: any[];
  userProfiles: any[];
  seatPlantAssignments: any[];
  seatLineAssignments: any[];
  plants: any[];
  lines: any[];
};

let currentUser: MockUser | null = null;
let db: MockDb;
let rpcFailure: string | null = null;
let entitlementRemaining = 5;
let entitlementState = "ACTIVE";
let nextInvitationNumber = 1;

class QueryBuilder {
  private filters: Array<(row: any) => boolean> = [];
  private orderBy: { col: string; asc: boolean } | null = null;
  private updatePayload: any = null;

  constructor(private table: string) {}

  select(_cols: string) {
    return this;
  }

  update(payload: any) {
    this.updatePayload = payload;
    return this;
  }

  async single() {
    const row = this.run()[0] ?? null;
    return { data: row, error: row ? null : new Error("Row not found") };
  }

  eq(column: string, value: any) {
    this.filters.push((row) => row[column] === value);
    return this;
  }

  in(column: string, values: any[]) {
    this.filters.push((row) => values.includes(row[column]));
    return this;
  }

  order(column: string, opts?: { ascending?: boolean }) {
    this.orderBy = { col: column, asc: opts?.ascending !== false };
    return this;
  }

  limit(_count: number) {
    return this;
  }

  async maybeSingle() {
    const rows = this.run();
    return { data: rows[0] ?? null, error: null };
  }

  then(resolve: (value: any) => void) {
    resolve({ data: this.run(), error: null });
    return Promise.resolve();
  }

  private run() {
    let source: any[] = [];
    if (this.table === "seats") source = db.seats;
    if (this.table === "companies") source = [{ id: db.companyId, company_name: "RxTrace Co", deleted_at: null }];
    if (this.table === "seat_invitations") source = db.seatInvitations;
    if (this.table === "user_profiles") source = db.userProfiles;
    if (this.table === "seat_plant_assignments") source = db.seatPlantAssignments;
    if (this.table === "seat_line_assignments") source = db.seatLineAssignments;
    if (this.table === "plants") source = db.plants;
    if (this.table === "plant_production_lines") source = db.lines;

    let rows = source.filter((row) => this.filters.every((fn) => fn(row)));
    if (this.updatePayload) {
      for (const row of rows) Object.assign(row, this.updatePayload);
    }
    if (this.table === "seat_plant_assignments") {
      rows = rows.map((row) => ({
        ...row,
        plants: db.plants.find((p) => p.id === row.plant_id) ?? null,
      }));
    }
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      rows = rows.sort((a, b) => {
        const left = a[col] ?? "";
        const right = b[col] ?? "";
        return asc ? String(left).localeCompare(String(right)) : String(right).localeCompare(String(left));
      });
    }
    return rows;
  }
}

function createMockClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: currentUser }, error: currentUser ? null : new Error("Unauthorized") }),
    },
    from: (table: string) => {
      const qb: any = new QueryBuilder(table);
      qb.insert = async (payload: any) => {
        const rows = Array.isArray(payload) ? payload : [payload];
        if (table === "seat_line_assignments") db.seatLineAssignments.push(...rows);
        return { data: rows, error: null };
      };
      qb.upsert = async (payload: any, opts?: { onConflict?: string }) => {
        const conflictKey = opts?.onConflict || "id";
        const index = db.userProfiles.findIndex((row) => row[conflictKey] === payload[conflictKey]);
        if (index >= 0) db.userProfiles[index] = { ...db.userProfiles[index], ...payload };
        else db.userProfiles.push({ created_at: new Date().toISOString(), ...payload });
        return { data: payload, error: null };
      };
      return qb;
    },
    rpc: async (name: string, params: Record<string, any>) => {
      if (name === "get_company_entitlement_snapshot") {
        return { data: { state: entitlementState, limits: { seat: 5 }, remaining: { seat: entitlementRemaining } }, error: null };
      }
      if (name === "create_seat_invitation_atomic") {
        if (rpcFailure) return { data: null, error: new Error(rpcFailure) };
        const sequence = nextInvitationNumber++;
        const seatId = `seat-${sequence}`;
        const invitationId = `invite-${sequence}`;
        const rawToken = `token-${sequence}`;
        const tokenHash = hashSeatInviteToken(rawToken);
        const createdSeat = {
          id: seatId,
          company_id: db.companyId,
          email: params.p_email,
          normalized_email: String(params.p_email).toLowerCase(),
          full_name: params.p_full_name ?? null,
          role: params.p_role,
          status: "pending",
          active: false,
          user_id: null,
          invited_at: new Date().toISOString(),
          activated_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        db.seats.push(createdSeat);
        const createdInvitation = {
          id: invitationId,
          seat_id: seatId,
          company_id: db.companyId,
          email: params.p_email,
          token_hash: tokenHash,
          status: "pending",
          expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
          consumed_at: null,
          created_at: new Date().toISOString(),
        };
        db.seatInvitations.push(createdInvitation);
        for (const plantId of params.p_plant_ids || []) {
          db.seatPlantAssignments.push({ company_id: db.companyId, seat_id: seatId, plant_id: plantId, status: "active" });
        }
        for (const lineId of params.p_line_ids || []) {
          const line = db.lines.find((item) => item.id === lineId);
          if (line) db.seatLineAssignments.push({ company_id: db.companyId, seat_id: seatId, plant_id: line.plant_id, production_line_id: lineId, status: "pending" });
        }
        return {
          data: {
            success: true,
            seat: createdSeat,
            invitation_id: invitationId,
            token: rawToken,
            invite_url: `/invite/accept?token=${rawToken}`,
            expires_at: createdInvitation.expires_at,
          },
          error: null,
        };
      }

      if (name === "accept_seat_invitation") {
        const invite = db.seatInvitations.find((i) => i.token_hash === params.p_token_hash);
        if (!invite) return { data: null, error: new Error("INVITATION_NOT_FOUND") };
        const seat = db.seats.find((s) => s.id === invite.seat_id);
        if (!seat) return { data: null, error: new Error("SEAT_NOT_FOUND") };
        seat.user_id = params.p_user_id;
        seat.status = "active";
        seat.active = true;
        seat.activated_at = new Date().toISOString();
        seat.updated_at = new Date().toISOString();
        invite.status = "accepted";
        invite.consumed_at = new Date().toISOString();
        db.seatPlantAssignments.filter((a) => a.seat_id === seat.id && a.status === "pending").forEach((a) => { a.status = "active"; });
        db.seatLineAssignments.filter((a) => a.seat_id === seat.id && a.status === "pending").forEach((a) => { a.status = "active"; });
        return { data: { success: true, seat, invitation_id: invite.id }, error: null };
      }

      if (name === "get_company_entitlement_snapshot") {
        return {
          data: {
            limits: { seat: 5 },
            usage: { seat: db.seats.filter((s) => s.status === "active" && s.active).length },
            remaining: {
              seat: Math.max(0, 5 - db.seats.filter((s) => s.status === "active" && s.active).length),
            },
            state: "ACTIVE",
          },
          error: null,
        };
      }

      return { data: null, error: new Error(`Unknown rpc: ${name}`) };
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => createMockClient(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdmin: () => createMockClient(),
}));

vi.mock("@/lib/company/resolve", () => ({
  resolveCompanyForUser: async (_client: any, userId: string) => {
    if (userId === "owner-1") return { companyId: db.companyId, isOwner: true, company: { id: db.companyId } };
    if (userId === "invited-1") return { companyId: db.companyId, isOwner: false, company: { id: db.companyId } };
    if (userId === "operator-1") return { companyId: db.companyId, isOwner: false, company: { id: db.companyId } };
    return null;
  },
}));

vi.mock("@/lib/email", () => ({
  sendInviteEmail: async () => ({ success: true, provider: "smtp" }),
}));

describe("invite -> profile -> seat integration guard", () => {
  beforeEach(() => {
    db = {
      companyId: "company-1",
      seats: [],
      seatInvitations: [],
      userProfiles: [],
      seatPlantAssignments: [],
      seatLineAssignments: [],
      plants: [{ id: "plant-1", company_id: "company-1", status: "active", name: "Plant A" }],
      lines: [{ id: "line-1", company_id: "company-1", plant_id: "plant-1", is_active: true, name: "Line A" }],
    };
    rpcFailure = null;
    entitlementRemaining = 5;
    entitlementState = "ACTIVE";
    nextInvitationNumber = 1;
    currentUser = null;
  });

  it("rejects malformed email with a readable validation error", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "owner-1", email: "owner@rxtrace.in" };
    const response = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "bad", role: "operator" }) }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ success: false, error: { message: "Invalid email" } });
  });

  it("maps duplicate and quota failures from the atomic invitation routine", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "owner-1", email: "owner@rxtrace.in" };
    rpcFailure = "SEAT_ALREADY_EXISTS";
    const duplicate = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "member@rxtrace.in", role: "auditor" }) }));
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: { message: "Duplicate invitation" } });
    rpcFailure = "SEAT_QUOTA_EXCEEDED";
    const quota = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "member@rxtrace.in", role: "auditor" }) }));
    expect(quota.status).toBe(403);
    expect(await quota.json()).toMatchObject({ error: { message: "Seat quota exceeded" } });
  });

  it("checks the authenticated company's remaining seat quota before creating an invitation", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "owner-1", email: "owner@rxtrace.in" };
    entitlementRemaining = 1;
    db.seats.push({ id: "pending-1", company_id: db.companyId, status: "pending" });
    const response = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "member@rxtrace.in", role: "auditor" }) }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { message: "Seat quota exceeded" } });
    expect(db.seats).toHaveLength(1);
  });

  it("denies invitations from users without company seat permission", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "operator-1", email: "operator@rxtrace.in" };
    db.seats.push({ id: "operator-seat", company_id: db.companyId, user_id: "operator-1", role: "operator", status: "active", active: true });
    const response = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "member@rxtrace.in" }) }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { message: "Your role cannot invite users." } });
  });

  it("creates plant and line assignments when selected", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "owner-1", email: "owner@rxtrace.in" };
    const response = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "member@rxtrace.in", plant_ids: ["plant-1"], line_ids: ["line-1"] }) }));
    expect(response.status).toBe(200);
    expect(db.seatPlantAssignments).toHaveLength(1);
    expect(db.seatLineAssignments).toMatchObject([{ production_line_id: "line-1", plant_id: "plant-1", status: "pending" }]);
  });

  it("creates invite, accepts it, ensures profile exists, and returns seat in owner API", async () => {
    const { POST: invitePost } = await import("@/app/api/admin/seats/invite/route");
    const { POST: acceptPost } = await import("@/app/api/user/seats/invitations/accept/route");
    const { GET: seatsGet } = await import("@/app/api/user/seats/route");

    currentUser = { id: "owner-1", email: "owner@rxtrace.in", user_metadata: { full_name: "Owner" } };
    const inviteReq = new Request("http://localhost/api/admin/seats/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
        full_name: "Member Name",
        email: "member@rxtrace.in",
        role: "auditor",
      }),
    });
    const inviteRes = await invitePost(inviteReq);
    expect(inviteRes.status).toBe(200);
    const invitePayload = await inviteRes.json();
    expect(invitePayload).toMatchObject({ success: true, message: "Invitation sent successfully" });
    expect(invitePayload.invitationLink).toContain("/invite/accept?token=token-1");
    expect(invitePayload).toMatchObject({ invitationId: "invite-1", invitationStatus: "pending", deliveryStatus: "sent" });
    expect(invitePayload.seat.full_name).toBe("Member Name");
    expect(db.seatPlantAssignments).toHaveLength(0);

    currentUser = { id: "invited-1", email: "member@rxtrace.in", user_metadata: { full_name: "Member Name" } };
    const acceptReq = new Request("http://localhost/api/user/seats/invitations/accept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "token-1" }),
    });
    const acceptRes = await acceptPost(acceptReq);
    expect(acceptRes.status).toBe(200);

    const acceptedSeat = db.seats.find((s) => s.email === "member@rxtrace.in");
    expect(acceptedSeat?.status).toBe("active");

    const profile = db.userProfiles.find((p) => p.user_id === "invited-1");
    expect(profile).toBeTruthy();

    currentUser = { id: "owner-1", email: "owner@rxtrace.in", user_metadata: { full_name: "Owner" } };
    const seatsRes = await seatsGet();
    expect(seatsRes.status).toBe(200);
    const payload = await seatsRes.json();
    expect(payload.seats.length).toBe(1);
    expect(payload.seats[0].status).toBe("active");
  });

  it("creates a fresh seat and invitation using the corrected normalized email after deactivation", async () => {
    const { POST } = await import("@/app/api/admin/seats/invite/route");
    currentUser = { id: "owner-1", email: "owner@rxtrace.in" };
    db.seats.push({ id: "old-seat", company_id: db.companyId, email: "wrong@rxtrace.in", normalized_email: "wrong@rxtrace.in", status: "deactivated", active: false });
    db.seatInvitations.push({ id: "old-invite", seat_id: "old-seat", company_id: db.companyId, email: "wrong@rxtrace.in", status: "revoked" });
    const response = await POST(new Request("http://localhost/api/admin/seats/invite", { method: "POST", body: JSON.stringify({ email: "  Corrected@RxTrace.in  ", role: "auditor" }) }));
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(db.seats).toHaveLength(2);
    expect(db.seats[1]).toMatchObject({ id: "seat-1", email: "corrected@rxtrace.in", normalized_email: "corrected@rxtrace.in", status: "pending" });
    expect(db.seatInvitations[1]).toMatchObject({ id: "invite-1", email: "corrected@rxtrace.in", status: "pending" });
    expect(payload.invitationId).toBe("invite-1");
    expect(payload.invitationLink).toContain("token-1");
  });
});
