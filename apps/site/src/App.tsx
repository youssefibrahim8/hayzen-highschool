import { Computes } from "@/components/sections/computes";
import { Download } from "@/components/sections/download";
import { Faq } from "@/components/sections/faq";
import { Features } from "@/components/sections/features";
import { Feedback } from "@/components/sections/feedback";
import { Footer } from "@/components/sections/footer";
import { Hero } from "@/components/sections/hero";
import { HowItWorks } from "@/components/sections/how-it-works";
import { Ipad } from "@/components/sections/ipad";
import { Modes } from "@/components/sections/modes";
import { Nav } from "@/components/sections/nav";
import { Themes } from "@/components/sections/themes";
import { Universities } from "@/components/sections/universities";

export function App() {
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-foreground focus:px-4 focus:py-2 focus:text-background"
      >
        Skip to content
      </a>
      <Nav />
      <main id="main">
        <Hero />
        <Modes />
        <Ipad />
        <HowItWorks />
        <Features />
        <Computes />
        <Universities />
        <Themes />
        <Download />
        <Feedback />
        <Faq />
      </main>
      <Footer />
    </>
  );
}
