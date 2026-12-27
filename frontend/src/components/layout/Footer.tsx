import { IconBrandGithub, IconBrandX } from "@tabler/icons-react";

export function Footer() {
  const currentYear = new Date().getFullYear();

  return (
    <footer className="mx-auto mt-auto flex w-full max-w-[960px] items-center justify-between gap-2 px-4 py-4 text-muted-foreground max-sm:text-[13px] sm:px-8">
      <p>&copy; {currentYear} BrainLattice. All rights reserved.</p>
      <div className="flex items-center gap-1.5">
        <a
          href="https://github.com/rickytang666"
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-[30px] w-[30px] items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground"
          title="View author's GitHub"
        >
          <IconBrandGithub className="h-4 w-4" stroke={1.75} />
        </a>
        <a
          href="https://x.com/_rickytang"
          target="_blank"
          rel="noopener noreferrer"
          className="flex h-[30px] w-[30px] items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground"
          title="Follow author on X"
        >
          <IconBrandX className="h-4 w-4" stroke={1.75} />
        </a>
      </div>
    </footer>
  );
}
