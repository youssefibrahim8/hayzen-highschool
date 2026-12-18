import notes from "@/assets/mascot/notes.webp";
import ipad from "@/assets/shots/ipad.webp";
import phone from "@/assets/shots/phone.webp";

const STEPS = [
  { k: "Pair", v: "Scan the QR code from Hayzen on your laptop while both are on the same Wi-Fi." },
  { k: "Install", v: "Tap Add to Home Screen in Safari. No App Store, Mac or developer account." },
  {
    k: "Write",
    v: "When class starts, the lecture opens beside today's notebook. Your Apple Pencil notes sync back to the laptop.",
  },
];

export function Ipad() {
  return (
    <section id="ipad" className="scroll-mt-24 border-y-[1.5px] border-border bg-surface">
      <div className="mx-auto max-w-6xl px-4 py-24 sm:py-32">
        <div className="flex items-end gap-6">
          <div className="flex-1">
            <p className="eyebrow">iPad and phone</p>
            <h2 className="mt-3 max-w-2xl font-display text-4xl font-bold text-balance sm:text-5xl">
              Take your notes where the lecture is.
            </h2>
          </div>
          <img
            src={notes}
            alt=""
            width={256}
            height={256}
            className="mascot hidden w-32 sm:block"
          />
        </div>

        <ol className="mt-10 grid gap-6 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.k} className="border-t-[1.5px] border-border pt-4">
              <div className="flex items-baseline gap-3">
                <span className="font-mono text-[12px] text-muted-foreground">0{i + 1}</span>
                <span className="font-display text-[21px] font-bold">{s.k}</span>
              </div>
              <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">{s.v}</p>
            </li>
          ))}
        </ol>

        <div className="relative mt-14 pr-[12%]">
          <div className="rounded-[34px] border-[1.5px] border-[#333] bg-[#121212] p-3 sm:p-5">
            <img
              src={ipad}
              width={1176}
              height={761}
              className="block h-auto w-full rounded-[18px]"
              alt="Hayzen on an iPad during class: the STAT 2507 lecture slides beside a handwritten notebook page about the Central Limit Theorem."
            />
          </div>
          <div className="absolute -bottom-8 right-0 w-[22%] rounded-[28px] border-[1.5px] border-[#333] bg-[#121212] p-1.5 sm:p-2.5">
            <img
              src={phone}
              width={390}
              height={844}
              className="block h-auto w-full rounded-[20px]"
              alt="Hayzen on a phone: today's classes and tomorrow's timetable."
            />
          </div>
        </div>

        <p className="mt-16 max-w-[52ch] text-[14px] leading-relaxed text-muted-foreground">
          On a phone the same link shows Today, your courses and Ask instead of the writing desk.
        </p>
      </div>
    </section>
  );
}
