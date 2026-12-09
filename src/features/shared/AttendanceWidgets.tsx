import { Badge } from "@/components/ui/badge";
import type {
  AttendanceMarkStatus,
  AttendanceSessionStatus,
} from "@/types/attendance";

export function SessionStatusBadge({ status }: { status: AttendanceSessionStatus }) {
  const variant =
    status === "Submitted"
      ? "success"
      : status === "In Progress" || status === "Awaiting Attendance"
        ? "warning"
        : status === "Cancelled"
          ? "destructive"
          : status === "Closed"
            ? "default"
            : "outline";
  return (
    <Badge variant={variant} className="whitespace-nowrap text-[10px]">
      {status}
    </Badge>
  );
}

export function MarkStatusBadge({ status }: { status: AttendanceMarkStatus }) {
  const variant =
    status === "PRESENT" || status === "OD" || status === "EVENT_PARTICIPATED"
      ? "success"
      : status === "ABSENT"
        ? "destructive"
        : "warning";

  const label =
    status === "OD"
      ? "Present (OD)"
      : status === "EVENT_PARTICIPATED"
        ? "Event"
        : status;

  return (
    <Badge variant={variant} className="whitespace-nowrap font-mono text-[10px]">
      {label}
    </Badge>
  );
}
