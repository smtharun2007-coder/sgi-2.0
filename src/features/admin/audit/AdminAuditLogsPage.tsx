import * as React from "react";
import { ClipboardList, Download, Lock, RefreshCw, Search } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { formatDateTime12h } from "@/lib/dateTimeFormat";
import {
  fetchAuditLogsForExport,
  listAuditLogsPage,
} from "@/services/adminSupabaseService";
import type { AdminAuditLogEntry } from "@/types/admin";
import { downloadCsvFile } from "@/utils/exportCsv";

const ENTITY_TYPES: Array<"ALL" | AdminAuditLogEntry["entityType"]> = [
  "ALL",
  "USER",
  "BATCH",
  "ACADEMIC_YEAR",
  "SEMESTER",
  "SEMESTER_WORKFLOW",
  "SUBJECT",
  "SGI_RULE",
  "ATTENDANCE",
  "SAP",
  "LEAP",
  "ANNOUNCEMENT",
  "SETTINGS",
  "PROFILE",
];

export function AdminAuditLogsPage() {
  const [entityFilter, setEntityFilter] =
    React.useState<"ALL" | AdminAuditLogEntry["entityType"]>("ALL");
  const [actorRoleFilter, setActorRoleFilter] =
    React.useState<"ALL" | "admin" | "mentor" | "system">("ALL");
  const [searchInput, setSearchInput] = React.useState("");
  const query = useDebouncedValue(searchInput, 250);
  const [page, setPage] = React.useState(1);
  const pageSize = 12;

  const [rows, setRows] = React.useState<AdminAuditLogEntry[]>([]);
  const [totalCount, setTotalCount] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [exporting, setExporting] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState("");

  React.useEffect(() => {
    setPage(1);
  }, [entityFilter, actorRoleFilter, query]);

  const loadPage = React.useCallback(async () => {
    setLoading(true);
    setErrorMsg("");
    try {
      const res = await listAuditLogsPage({
        entityType: entityFilter,
        actorRole: actorRoleFilter,
        search: query,
        page,
        pageSize,
      });
      setRows(res.rows);
      setTotalCount(res.totalCount);
    } catch (err) {
      setRows([]);
      setTotalCount(0);
      setErrorMsg(err instanceof Error ? err.message : "Unable to load audit logs from Supabase.");
    } finally {
      setLoading(false);
    }
  }, [actorRoleFilter, entityFilter, page, query]);

  React.useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const handleExport = async () => {
    setExporting(true);
    setErrorMsg("");
    try {
      const exportRows = await fetchAuditLogsForExport({
        entityType: entityFilter,
        actorRole: actorRoleFilter,
        search: query,
      });
      downloadCsvFile(
        "sgi_admin_audit_logs",
        [
          "Action",
          "Entity Type",
          "Entity ID",
          "Actor",
          "Actor Role",
          "Previous Value",
          "Updated Value",
          "Reason",
          "Timestamp",
        ],
        exportRows.map((l) => [
          l.action,
          l.entityType,
          l.entityId,
          l.actorIdentifier,
          l.actorRole,
          l.previousValue ?? "—",
          l.updatedValue ?? "—",
          l.reason ?? "—",
          l.createdAt,
        ])
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to export audit logs.");
    } finally {
      setExporting(false);
    }
  };

  return (
    <AppShell
      portal="admin"
      title="Administrative Audit Logs"
      subtitle="Live Centralized Append-Only Activity History (public.audit_logs)"
      breadcrumbs={[
        { label: "Admin Portal", to: "/admin/dashboard" },
        { label: "Audit Logs" },
      ]}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-card p-4 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <Lock className="h-4 w-4 shrink-0 text-primary" />
            <span>
              Audit logs are <strong className="text-foreground">append-only &amp; immutable</strong>{" "}
              in PostgreSQL (<span className="font-mono">REVOKE UPDATE, DELETE</span> &amp;
              SECURITY DEFINER RPC). No edits or deletions are permitted.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadPage()}
              disabled={loading}
              className="gap-1.5 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleExport()}
              disabled={exporting || loading}
              className="gap-1.5 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              {exporting ? "Exporting..." : "Export Audit CSV"}
            </Button>
          </div>
        </div>

        <Card>
          <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <ClipboardList className="h-4 w-4 text-primary" />
              Activity History ({totalCount} entries)
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter entity type"
                value={entityFilter}
                onChange={(e) =>
                  setEntityFilter(e.target.value as "ALL" | AdminAuditLogEntry["entityType"])
                }
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    Entity: {t}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter actor role"
                value={actorRoleFilter}
                onChange={(e) =>
                  setActorRoleFilter(e.target.value as "ALL" | "admin" | "mentor" | "system")
                }
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="ALL">Role: ALL</option>
                <option value="admin">admin</option>
                <option value="mentor">mentor</option>
                <option value="system">system</option>
              </select>
              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search action, entity, actor..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            {errorMsg ? (
              <ErrorState message={errorMsg} onRetry={() => void loadPage()} />
            ) : loading ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : rows.length === 0 ? (
              <EmptyState
                icon={ClipboardList}
                title="No matching audit records"
                description="Administrative actions automatically record verified entries in public.audit_logs."
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Action</TableHead>
                    <TableHead>Entity</TableHead>
                    <TableHead>Actor</TableHead>
                    <TableHead>Previous Value</TableHead>
                    <TableHead>Updated Value</TableHead>
                    <TableHead>Reason / Remarks</TableHead>
                    <TableHead>Timestamp</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell className="font-mono text-xs font-semibold">
                        {log.action}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="outline" className="text-[10px]">
                          {log.entityType}
                        </Badge>{" "}
                        <span className="font-mono">{log.entityId}</span>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="font-mono">{log.actorIdentifier}</div>
                        <div className="text-[10px] text-muted-foreground">{log.actorRole}</div>
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={log.previousValue}>
                        {log.previousValue ?? "—"}
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs" title={log.updatedValue}>
                        {log.updatedValue ?? "—"}
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-xs text-muted-foreground" title={log.reason}>
                        {log.reason ?? "—"}
                      </TableCell>
                      <TableCell className="font-mono text-[11px] text-muted-foreground">
                        {formatDateTime12h(log.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <Pagination
              page={page}
              pageSize={pageSize}
              totalItems={totalCount}
              onPageChange={setPage}
            />
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
