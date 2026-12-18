import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { buttonVariants } from "~/components/ui/button";
import { EmptyNote, PageHeader } from "~/components/bits";

/** Any address the app doesn't know: say so and offer the way home. */
export function NotFound() {
  useEffect(() => {
    document.title = "Not found · Hayzen";
  }, []);
  return (
    <div className="enter">
      <PageHeader title="This page doesn't exist" />
      <EmptyNote
        action={
          <Link to="/" className={buttonVariants({ size: "sm", variant: "outline" })}>
            Back to Today
          </Link>
        }
      >
        The link may be old, or a course or chat it pointed to was removed.
      </EmptyNote>
    </div>
  );
}
