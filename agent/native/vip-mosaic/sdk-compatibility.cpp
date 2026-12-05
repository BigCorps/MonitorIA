// Compile and link this probe with the same SDK and flags as the real preview.
// main deliberately performs no capture, window enumeration, or device access.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include "wgc-interop.h"
#include "capture-policy.h"
#include <coroutine>

static_assert(__cplusplus >= 202002L, "The VIP preview requires standard C++20 coroutines");
static_assert([] {
    vip_wgc::FrameStreamProbe stream;
    constexpr auto gap = vip_wgc::frame_stream_gap_ms;
    if (stream.due(gap)) return false;
    stream.observe(gap);
    if (stream.due(2 * gap - 1) || !stream.due(2 * gap)) return false;
    stream.observe(2 * gap + 1); // A single frame does not rearm the probe.
    if (stream.due(4 * gap)) return false;
    stream.observe(4 * gap);
    stream.observe(4 * gap + 1); // Normal frame flow resumes.
    return stream.due(5 * gap + 1);
}());

::winrt::Windows::Foundation::IAsyncAction probe_coroutine() {
    co_return;
}

// Export the probe to preserve the linker references even with dead-code removal.
extern "C" __declspec(dllexport) void check_wgc_sdk(HWND window) {
    (void)probe_coroutine();
    ::winrt::com_ptr<ID3D11Device> device;
    ::winrt::check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, nullptr));
    auto item = vip_wgc::capture_item_for_window(window);
    auto pool = ::winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(vip_wgc::project_device(device),
        ::winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, item.Size());
    auto session = pool.CreateCaptureSession(item);
    session.IsCursorCaptureEnabled(false);
    const auto frame = pool.TryGetNextFrame();
    if (frame) (void)vip_wgc::read_texture(frame.Surface());
}

int main() { return 0; }
