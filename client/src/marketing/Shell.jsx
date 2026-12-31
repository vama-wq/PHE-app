// The plain navy screen around sign-in and "owner only" messages.
export default function Shell({ children }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-navy via-navy-700 to-navy-900 px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3 text-white">
          <img src="/logo.png" alt="" className="h-12 w-12 rounded-xl bg-white p-1" />
          <div>
            <div className="text-[22px] font-bold leading-tight">PHE Marketing</div>
            <div className="text-[15px] text-navy-100">Peena Heat Elements</div>
          </div>
        </div>
        <div className="rounded-2xl bg-white p-5 shadow-2xl sm:p-7">{children}</div>
        <p className="mt-6 text-center text-sm text-navy-100">
          <a href="/" className="inline-flex min-h-[44px] items-center underline-offset-2 hover:underline">Open the factory app instead</a>
        </p>
      </div>
    </div>
  );
}
