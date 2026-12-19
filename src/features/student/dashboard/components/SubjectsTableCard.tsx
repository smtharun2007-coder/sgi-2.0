import * as React from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { sortSubjectsDefaultOrder } from "@/domain/sgiRules";
import type { SubjectMarkRow } from "@/types/sgi";

type SubjectCellDisplay = number | "AB" | "NIL" | null;

type SubjectRowDisplay = Omit<SubjectMarkRow, "cat1" | "cat2" | "cat3"> & {
  cat1: SubjectCellDisplay;
  cat2: SubjectCellDisplay;
  cat3: SubjectCellDisplay;
};

interface SubjectsTableCardProps {
  semester: number;
  subjects: SubjectRowDisplay[];
}

function renderCatCell(val: SubjectCellDisplay) {
  if (val === "NIL") return <span className="text-muted-foreground">NIL</span>;
  if (val === "AB") return <span className="font-semibold text-amber-600 dark:text-amber-400">AB</span>;
  if (val === null || val === undefined) return "—";
  return `${val}/100`;
}

export function SubjectsTableCard({ semester, subjects }: SubjectsTableCardProps) {
  const [subjectQuery, setSubjectQuery] = React.useState("");

  const filteredSubjects = React.useMemo(() => {
    const ordered = sortSubjectsDefaultOrder(subjects);
    const q = subjectQuery.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter((sub) => {
      const typeLabel = sub.isInternal ? "internal" : "non-internal";
      return (
        sub.name.toLowerCase().includes(q) ||
        sub.code.toLowerCase().includes(q) ||
        typeLabel.includes(q)
      );
    });
  }, [subjectQuery, subjects]);

  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <CardTitle>Semester {semester} Subjects &amp; Marks</CardTitle>
          <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-primary">
            <Link to={`/academics/semester/${semester}`}>
              Full Sheet
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={subjectQuery}
            onChange={(e) => setSubjectQuery(e.target.value)}
            placeholder="Filter by code, name, type..."
            className="h-9 pl-9 text-xs"
          />
        </div>
      </CardHeader>
      <CardContent className="px-0 pb-2 sm:px-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Code</TableHead>
              <TableHead>Subject</TableHead>
              <TableHead className="w-[140px] text-center">Type</TableHead>
              <TableHead className="text-center">Credits</TableHead>
              <TableHead className="text-center">CAT 1 (100)</TableHead>
              <TableHead className="text-center">CAT 2 (100)</TableHead>
              <TableHead className="text-center">CAT 3 (100)</TableHead>
              <TableHead className="text-center">CA %</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredSubjects.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={8}
                  className="py-8 text-center text-sm text-muted-foreground"
                >
                  {subjects.length === 0 && !subjectQuery.trim()
                    ? "No semester subjects recorded in your workflow yet."
                    : `No subjects match “${subjectQuery}”.`}
                </TableCell>
              </TableRow>
            ) : (
              filteredSubjects.map((sub) => (
                <TableRow key={sub.code}>
                  <TableCell className="whitespace-nowrap font-mono text-xs font-semibold text-foreground">
                    {sub.code}
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-medium text-foreground">
                    {sub.name}
                  </TableCell>
                  <TableCell className="text-center">
                    <Badge
                      variant={sub.isInternal ? "default" : "outline"}
                      className="whitespace-nowrap"
                    >
                      {sub.isInternal ? "Internal" : "Non-internal"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-center font-mono text-xs">
                    {sub.credits}
                  </TableCell>
                  <TableCell className="text-center font-mono text-xs">
                    {renderCatCell(sub.cat1)}
                  </TableCell>
                  <TableCell className="text-center font-mono text-xs">
                    {renderCatCell(sub.cat2)}
                  </TableCell>
                  <TableCell className="text-center font-mono text-xs">
                    {renderCatCell(sub.cat3)}
                  </TableCell>
                  <TableCell className="text-center font-mono text-xs font-semibold">
                    {sub.finalCaPercent !== null ? `${sub.finalCaPercent}%` : "—"}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
