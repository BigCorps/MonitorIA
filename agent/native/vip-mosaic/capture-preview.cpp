#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <dwmapi.h>
#include <wtsapi32.h>
#include "wgc-interop.h"
#include "capture-policy.h"
#include "editor-stream.h"
#include "mosaic-resource.h"
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <cwchar>
#include <initializer_list>
#include <new>
#include <string>
#include <vector>

namespace {
using ProjectedFramePool = ::winrt::Windows::Graphics::Capture::Direct3D11CaptureFramePool;
using ProjectedSession = ::winrt::Windows::Graphics::Capture::GraphicsCaptureSession;
using ProjectedPixelFormat = ::winrt::Windows::Graphics::DirectX::DirectXPixelFormat;
using ProjectedInspectable = ::winrt::Windows::Foundation::IInspectable;

constexpr int list_id = 100, status_id = 106;
constexpr int refresh_id = 101, capture_id = 102, stop_id = 103, save_id = 104, diagnostic_id = 105;
constexpr UINT capture_closed = WM_APP + 1, editor_disconnected = WM_APP + 2;
std::uint32_t capture_generation{};
HWND main_window{}, window_list{}, status_label{}, save_button{};
std::vector<HWND> windows;
std::vector<std::uint8_t> pixels, copy_pixels;
int pixel_width{}, pixel_height{};
HWND target{};
DWORD target_pid{}, target_thread{};
HANDLE target_process{};
ProjectedFramePool pool{ nullptr };
ProjectedSession session{ nullptr };
vip_wgc::ProjectedCaptureItem item{ nullptr };
vip_wgc::ProjectedDevice projected_device{ nullptr };
::winrt::event_token closed_event{};
::winrt::com_ptr<::ID3D11Device> device;
::winrt::com_ptr<::ID3D11DeviceContext> context;
::winrt::com_ptr<::ID3D11Texture2D> staging;
::winrt::Windows::Graphics::SizeInt32 expected{}, received{};
unsigned transient_surface_errors{};
bool compact_selector{};
bool authorized{}, session_available{true}, closed_event_registered{}, warp{}, paused{}, first_frame{};
D3D_FEATURE_LEVEL feature_level{};
UINT vendor_id{}, device_id{};
std::uint64_t pending_since{}, pending_frame_timestamp{}, restart_at{}, capture_started{};
std::uint64_t frames_seen{}, frames_shown{}, frames_skipped{}, resizes{};
vip_wgc::RetryPolicy recovery;
vip_wgc::FrameStreamProbe frame_stream;
vip_wgc::EditorStream editor_stream;
wchar_t const* last_failure_stage = L"nenhuma";
HRESULT last_result = S_OK, last_device_result = S_OK;

void ClearPreview(bool temporary = false) {
    editor_stream.Clear(temporary);
    std::vector<std::uint8_t>{}.swap(pixels);
    std::vector<std::uint8_t>{}.swap(copy_pixels);
    pixel_width = pixel_height = 0;
    EnableWindow(save_button, FALSE);
    InvalidateRect(main_window, nullptr, FALSE);
}

void CloseGraphics() {
    pending_since = 0;
    staging = nullptr;
    try { if (session) session.Close(); } catch (...) {}
    try { if (pool) pool.Close(); } catch (...) {}
    session = nullptr;
    pool = nullptr;
    projected_device = nullptr;
    context = nullptr;
    device = nullptr;
}

void StopCapture(wchar_t const* message) {
    ++capture_generation;
    authorized = false;
    restart_at = 0;
    CloseGraphics();
    try { if (item && closed_event_registered) item.Closed(closed_event); } catch (...) {}
    closed_event_registered = false;
    item = nullptr;
    if (target_process) CloseHandle(target_process);
    target_process = nullptr;
    target = nullptr;
    target_pid = target_thread = 0;
    ClearPreview();
    SetWindowTextW(status_label, message);
}

bool SameWindow() {
    DWORD pid{};
    return target && target_process && IsWindow(target) &&
        GetWindowThreadProcessId(target, &pid) == target_thread && pid == target_pid &&
        WaitForSingleObject(target_process, 0) == WAIT_TIMEOUT;
}

bool IsCandidate(HWND hwnd) {
    DWORD cloaked{};
    if (hwnd && SUCCEEDED(DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked) return false;
    return hwnd && hwnd != main_window && hwnd != GetShellWindow() &&
        IsWindowVisible(hwnd) && !IsIconic(hwnd) && GetAncestor(hwnd, GA_ROOT) == hwnd &&
        GetWindowTextLengthW(hwnd) > 0;
}

BOOL CALLBACK AddWindow(HWND hwnd, LPARAM) {
    if (!IsCandidate(hwnd)) return TRUE;
    wchar_t title[240]{};
    if (GetWindowTextW(hwnd, title, ARRAYSIZE(title)) > 0) {
        const LRESULT index = SendMessageW(window_list, LB_ADDSTRING, 0, reinterpret_cast<LPARAM>(title));
        if (index >= 0) {
            windows.push_back(hwnd);
            SendMessageW(window_list, LB_SETITEMDATA, static_cast<WPARAM>(index), windows.size() - 1);
        }
    }
    return TRUE;
}

void RefreshWindows() {
    windows.clear();
    SendMessageW(window_list, LB_RESETCONTENT, 0, 0);
    EnumWindows(AddWindow, 0);
}

void RecordFailure(wchar_t const* stage, HRESULT result) {
    last_failure_stage = stage;
    last_result = result;
    last_device_result = device ? device->GetDeviceRemovedReason() : S_OK;
}

bool IsRecoverable(HRESULT result) {
    switch (result) {
    case DXGI_ERROR_DEVICE_REMOVED: case DXGI_ERROR_DEVICE_RESET: case DXGI_ERROR_DEVICE_HUNG:
    case DXGI_ERROR_UNSUPPORTED: case DXGI_ERROR_DRIVER_INTERNAL_ERROR: case DXGI_ERROR_NOT_CURRENTLY_AVAILABLE:
        return true;
    }
    return result == E_FAIL || result == E_OUTOFMEMORY || result == HRESULT_FROM_WIN32(ERROR_TIMEOUT) ||
        result == HRESULT_FROM_WIN32(ERROR_RETRY);
}

void Recover(wchar_t const* stage, HRESULT result) {
    RecordFailure(stage, result);
    if (!session_available || !SameWindow()) {
        StopCapture(L"A janela autorizada não está mais disponível.");
        return;
    }
    const bool denied = result == E_ACCESSDENIED || result == DXGI_ERROR_ACCESS_DENIED;
    const auto delay = !denied && (IsRecoverable(result) || IsRecoverable(last_device_result))
        ? recovery.next_delay_ms() : 0;
    if (!delay) {
        StopCapture(L"A captura foi interrompida. Copie o diagnóstico para verificar a causa.");
        return;
    }
    CloseGraphics();
    first_frame = false;
    ClearPreview(true);
    restart_at = GetTickCount64() + delay;
    SetWindowTextW(status_label, L"Recuperando a prévia da janela autorizada…");
}

void OpenGraphics() {
    auto stage = L"item.size";
    try {
        if (!authorized || !session_available || !SameWindow()) {
            StopCapture(L"A janela autorizada não está mais disponível.");
            return;
        }
        const auto size = item.Size();
        expected = size;
        if (!vip_wgc::valid_size(size.Width, size.Height)) {
            if (size.Width <= 0 || size.Height <= 0) Recover(stage, HRESULT_FROM_WIN32(ERROR_RETRY));
            else {
                RecordFailure(stage, E_INVALIDARG);
                StopCapture(L"O tamanho da janela está fora do limite da prévia.");
            }
            return;
        }

        stage = L"D3D11CreateDevice";
        warp = recovery.use_warp();
        vendor_id = device_id = 0;
        feature_level = {};
        ::winrt::check_hresult(D3D11CreateDevice(nullptr, warp ? D3D_DRIVER_TYPE_WARP : D3D_DRIVER_TYPE_HARDWARE,
            nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION,
            device.put(), &feature_level, context.put()));
        if (auto dxgi = device.try_as<::IDXGIDevice>()) {
            ::winrt::com_ptr<::IDXGIAdapter> adapter;
            DXGI_ADAPTER_DESC desc{};
            if (SUCCEEDED(dxgi->GetAdapter(adapter.put())) && SUCCEEDED(adapter->GetDesc(&desc))) {
                vendor_id = desc.VendorId;
                device_id = desc.DeviceId;
            }
        }
        stage = L"project_device";
        projected_device = vip_wgc::project_device(device);
        stage = L"CreateFreeThreaded";
        pool = ProjectedFramePool::CreateFreeThreaded(projected_device, ProjectedPixelFormat::B8G8R8A8UIntNormalized, 2, expected);
        stage = L"CreateCaptureSession";
        session = pool.CreateCaptureSession(item);
        stage = L"IsCursorCaptureEnabled";
        session.IsCursorCaptureEnabled(false);
        stage = L"StartCapture";
        session.StartCapture();
        editor_stream.ReportGpu(warp);
        capture_started = GetTickCount64();
        first_frame = false;
        SetWindowTextW(status_label, L"Prévia local autorizada. Aguarde uma imagem.");
    } catch (const ::winrt::hresult_error& error) { Recover(stage, error.code()); }
      catch (const std::bad_alloc&) { Recover(stage, E_OUTOFMEMORY); }
      catch (...) { RecordFailure(stage, E_UNEXPECTED); StopCapture(L"Falha na captura. Copie o diagnóstico."); }
}

void StartCapture(HWND hwnd) {
    StopCapture(L"Selecione uma janela e autorize a prévia local.");
    if (!session_available || !IsCandidate(hwnd)) return;
    recovery = {};
    frame_stream = {};
    transient_surface_errors = 0;
    expected = received = {};
    frames_seen = frames_shown = frames_skipped = resizes = 0;
    vendor_id = device_id = 0;
    feature_level = {};
    warp = false;
    paused = false;
    first_frame = false;
    last_failure_stage = L"nenhuma";
    last_result = last_device_result = S_OK;
    auto stage = L"capture.support";
    try {
        if (!ProjectedSession::IsSupported()) ::winrt::throw_hresult(E_NOINTERFACE);
        stage = L"target.identity";
        target = hwnd;
        target_thread = GetWindowThreadProcessId(hwnd, &target_pid);
        if (!target_thread) ::winrt::throw_last_error();
        target_process = OpenProcess(SYNCHRONIZE, FALSE, target_pid);
        if (!SameWindow()) ::winrt::throw_hresult(E_HANDLE);
        stage = L"CreateForWindow";
        // Bind the item before the modal dialog. No capture session exists yet.
        item = vip_wgc::capture_item_for_window(hwnd);
        const auto generation = capture_generation;
        closed_event = item.Closed([generation, notify_window = main_window](vip_wgc::ProjectedCaptureItem const&, ProjectedInspectable const&) noexcept {
            PostMessageW(notify_window, capture_closed, generation, 0);
        });
        closed_event_registered = true;
        wchar_t title[240]{};
        GetWindowTextW(hwnd, title, ARRAYSIZE(title));
        const auto consent = std::wstring(compact_selector
            ? L"Autoriza a captura da janela abaixo? A MonitorIA envia a primeira imagem e as prévias solicitadas ao painel VIP da sua organização para configuração.\n\n"
            : L"Autoriza a prévia local da janela abaixo?\n\n") + title;
        const auto answer = MessageBoxW(main_window, consent.c_str(), L"MonitorIA VIP",
            MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION);
        if (generation != capture_generation || !session_available) return;
        if (answer != IDYES || !SameWindow() || !IsCandidate(hwnd)) {
            StopCapture(L"Prévia cancelada ou janela indisponível.");
            return;
        }
        authorized = true;
        OpenGraphics();
    } catch (const ::winrt::hresult_error& error) {
        RecordFailure(stage, error.code());
        StopCapture(L"Não conseguimos abrir a janela. Copie o diagnóstico.");
    } catch (...) {
        RecordFailure(stage, E_UNEXPECTED);
        StopCapture(L"Não conseguimos abrir a janela. Copie o diagnóstico.");
    }
}

void PollCapture() {
    if (!authorized) return;
    if (!session_available || !SameWindow()) {
        RecordFailure(L"target.identity", E_HANDLE);
        StopCapture(L"A janela autorizada não está mais disponível.");
        return;
    }
    const auto now = GetTickCount64();
    DWORD cloaked{};
    const bool hidden = IsIconic(target) || !IsWindowVisible(target) ||
        (SUCCEEDED(DwmGetWindowAttribute(target, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && cloaked);
    if (hidden) {
        if (!paused) {
            paused = true;
            pending_since = 0;
            staging = nullptr;
            ClearPreview(true);
            if (IsIconic(target)) editor_stream.ReportInterruption(3);
            SetWindowTextW(status_label, L"Janela temporariamente oculta. Restaure-a para continuar.");
        }
        return;
    }
    if (restart_at) {
        if (now >= restart_at) {
            restart_at = 0;
            paused = false;
            OpenGraphics();
        }
        return;
    }
    if (!pool) return;
    auto stage = L"TryGetNextFrame";
    try {
        if (paused) {
            stage = L"restore.item.size";
            const auto size = item.Size();
            if (!vip_wgc::valid_size(size.Width, size.Height)) return;
            stage = L"restore.FramePool.Recreate";
            // Drop queued frames captured before the window was hidden.
            pool.Recreate(projected_device, ProjectedPixelFormat::B8G8R8A8UIntNormalized, 2, size);
            expected = size;
            ++resizes;
            paused = false;
            first_frame = false;
            capture_started = now;
            SetWindowTextW(status_label, L"Janela restaurada. Aguarde uma imagem atual.");
        }
        stage = L"TryGetNextFrame";
        // The free-threaded pool supplies frames asynchronously. This timer is
        // the sole consumer and the only owner of D3D context/pool operations.
        auto frame = pool.TryGetNextFrame();
        if (frame) {
            ++frames_seen;
            received = frame.ContentSize();
            if (!vip_wgc::valid_size(received.Width, received.Height)) {
                ++frames_skipped;
                RecordFailure(L"ContentSize", E_INVALIDARG);
                pending_since = 0;
                first_frame = false;
                capture_started = now;
                ClearPreview(true);
                frame = nullptr;
            } else if (received.Width != expected.Width || received.Height != expected.Height) {
                stage = L"FramePool.Recreate";
                editor_stream.ReportInterruption(6);
                frame = nullptr; // No frame or surface is retained across Recreate.
                pending_since = 0;
                staging = nullptr;
                ClearPreview(true);
                pool.Recreate(projected_device, ProjectedPixelFormat::B8G8R8A8UIntNormalized, 2, received);
                expected = received;
                ++resizes;
                first_frame = false;
                capture_started = now;
                SetWindowTextW(status_label, L"Atualizando a prévia para o novo tamanho da janela…");
                return;
            }
        }
        if (pending_since) {
            stage = L"Map";
            D3D11_MAPPED_SUBRESOURCE mapping{};
            const auto hr = context->Map(staging.get(), 0, D3D11_MAP_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, &mapping);
            if (hr == DXGI_ERROR_WAS_STILL_DRAWING) {
                if (now - pending_since >= vip_wgc::pending_copy_timeout_ms) {
                    frame = nullptr;
                    Recover(L"Map.timeout", HRESULT_FROM_WIN32(ERROR_TIMEOUT));
                } else if (frame) ++frames_skipped;
                return;
            }
            ::winrt::check_hresult(hr);
            const auto pitch = static_cast<std::size_t>(expected.Width) * 4;
            if (!mapping.pData || mapping.RowPitch < pitch) {
                context->Unmap(staging.get(), 0);
                ::winrt::throw_hresult(E_FAIL);
            }
            // The CPU buffer was allocated before Map. No throwable allocation
            // or pool operation occurs before the matching Unmap.
            for (int row = 0; row < expected.Height; ++row) {
                std::memcpy(copy_pixels.data() + row * pitch,
                    static_cast<std::uint8_t const*>(mapping.pData) + row * mapping.RowPitch, pitch);
            }
            context->Unmap(staging.get(), 0);
            pending_since = 0;
            if (!SameWindow()) {
                frame = nullptr;
                StopCapture(L"A janela autorizada não está mais disponível.");
                return;
            }
            pixels.swap(copy_pixels);
            pixel_width = expected.Width;
            pixel_height = expected.Height;
            ++frames_shown;
            if (pending_frame_timestamp) frame_stream.observe(now);
            // The editor pipe is optional. Its allocation must not affect
            // the existing approved preview or trigger graphics recovery.
            try { editor_stream.Offer(pixels, pixel_width, pixel_height, now, pending_frame_timestamp); } catch (...) {}
            if (!first_frame) {
                first_frame = true;
                EnableWindow(save_button, TRUE);
                if (compact_selector) ShowWindow(main_window, SW_HIDE);
                SetWindowTextW(status_label, L"Imagem recebida. Prévia apenas neste computador.");
            }
            InvalidateRect(main_window, nullptr, FALSE);
        }
        if (frame) {
            stage = L"Surface.DXGI";
            const auto texture = vip_wgc::read_texture(frame.Surface());
            D3D11_TEXTURE2D_DESC source{};
            texture->GetDesc(&source);
            if (source.Width < static_cast<UINT>(expected.Width) || source.Height < static_cast<UINT>(expected.Height) ||
                source.SampleDesc.Count != 1 || source.Format != DXGI_FORMAT_B8G8R8A8_UNORM) ::winrt::throw_hresult(E_FAIL);
            if (!staging) {
                stage = L"CreateTexture2D";
                D3D11_TEXTURE2D_DESC desc{};
                desc.Width = static_cast<UINT>(expected.Width);
                desc.Height = static_cast<UINT>(expected.Height);
                desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
                desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
                desc.Usage = D3D11_USAGE_STAGING;
                desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
                ::winrt::check_hresult(device->CreateTexture2D(&desc, nullptr, staging.put()));
            }
            transient_surface_errors = 0;
            copy_pixels.resize(static_cast<std::size_t>(expected.Width) * expected.Height * 4);
            stage = L"CopySubresourceRegion";
            pending_frame_timestamp = 0;
            try {
                pending_frame_timestamp = vip_wgc::CaptureUtcMilliseconds(frame.SystemRelativeTime().count());
            } catch (...) {
                // A frame without a usable capture timestamp remains preview-only.
            }
            const D3D11_BOX region{0, 0, 0, static_cast<UINT>(expected.Width), static_cast<UINT>(expected.Height), 1};
            context->CopySubresourceRegion(staging.get(), 0, 0, 0, 0, texture.get(), 0, &region);
            context->Flush(); // Submit before polling the non-blocking readback.
            ::winrt::check_hresult(device->GetDeviceRemovedReason());
            pending_since = now;
        } else if (vip_wgc::first_frame_expired(first_frame, now - capture_started)) {
            Recover(L"first_frame.timeout", HRESULT_FROM_WIN32(ERROR_TIMEOUT));
        } else if (FAILED(device->GetDeviceRemovedReason())) {
            Recover(L"device.removed", device->GetDeviceRemovedReason());
        } else if (first_frame && frame_stream.due(now)) {
            // Keep the capture item and its consent. Only fresh, authorized
            // frames from the recreated pool may resume the preview.
            stage = L"frame_stream.Recreate";
            RecordFailure(L"frame_stream.waiting", HRESULT_FROM_WIN32(ERROR_TIMEOUT));
            editor_stream.ReportInterruption(7);
            staging = nullptr;
            ClearPreview(true);
            pool.Recreate(projected_device, ProjectedPixelFormat::B8G8R8A8UIntNormalized, 2, expected);
            SetWindowTextW(status_label, L"Aguardando uma imagem atual da janela autorizada…");
        }
    } catch (const ::winrt::hresult_error& error) {
        // A single incomplete surface can arrive during DWM or DPI changes.
        // Keep this generation only when the window and device still match.
        if (wcscmp(stage, L"Surface.DXGI") == 0 && error.code() == E_FAIL &&
                first_frame && session_available && SameWindow() && device &&
                SUCCEEDED(device->GetDeviceRemovedReason()) && ++transient_surface_errors <= 3) {
            ++frames_skipped;
            RecordFailure(stage, error.code());
            return;
        }
        transient_surface_errors = 0;
        Recover(stage, error.code());
    }
      catch (const std::bad_alloc&) { Recover(stage, E_OUTOFMEMORY); }
      catch (...) { RecordFailure(stage, E_UNEXPECTED); StopCapture(L"Falha na captura. Copie o diagnóstico."); }
}

void CopyDiagnostics() {
    wchar_t report[950]{};
    swprintf_s(report, ARRAYSIZE(report),
        L"MonitorIA VIP " VIP_APP_VERSION_WIDE L"\r\nEtapa: %ls\r\nHRESULT: 0x%08lX\r\nMotivo do dispositivo: 0x%08lX\r\n"
        L"Esperado: %d x %d | Recebido: %d x %d\r\nGPU: %ls | fabricante 0x%04X | dispositivo 0x%04X | nível 0x%X\r\n"
        L"Monitores: %d | DPI da janela: %u | DPI da prévia: %u\r\nQuadros recebidos: %llu | exibidos: %llu | descartados: %llu | redimensionamentos: %llu | tentativas: %u\r\n",
        last_failure_stage, static_cast<unsigned long>(last_result), static_cast<unsigned long>(last_device_result),
        expected.Width, expected.Height, received.Width, received.Height,
        warp ? L"WARP" : L"hardware", vendor_id, device_id, static_cast<unsigned>(feature_level), GetSystemMetrics(SM_CMONITORS),
        target ? GetDpiForWindow(target) : 0, GetDpiForWindow(main_window),
        static_cast<unsigned long long>(frames_seen), static_cast<unsigned long long>(frames_shown),
        static_cast<unsigned long long>(frames_skipped), static_cast<unsigned long long>(resizes), recovery.attempts);
    if (!OpenClipboard(main_window)) {
        SetWindowTextW(status_label, L"Não foi possível abrir a área de transferência. Tente novamente.");
        return;
    }
    bool copied = false;
    if (EmptyClipboard()) {
        auto set_clipboard = [](UINT format, const void* source, SIZE_T length) {
            if (!format) return false;
            const auto block = GlobalAlloc(GMEM_MOVEABLE, length);
            if (!block) return false;
            const auto contents = GlobalLock(block);
            if (!contents) { GlobalFree(block); return false; }
            std::memcpy(contents, source, length);
            GlobalUnlock(block);
            if (!SetClipboardData(format, block)) { GlobalFree(block); return false; }
            return true;
        };
        const DWORD disabled = 0;
        set_clipboard(RegisterClipboardFormatW(L"CanIncludeInClipboardHistory"), &disabled, sizeof(disabled));
        set_clipboard(RegisterClipboardFormatW(L"CanUploadToCloudClipboard"), &disabled, sizeof(disabled));
        copied = set_clipboard(CF_UNICODETEXT, report, (std::wcslen(report) + 1) * sizeof(wchar_t));
    }
    CloseClipboard();
    SetWindowTextW(status_label, copied ? L"Diagnóstico copiado." : L"Não foi possível copiar o diagnóstico.");
}

void SaveEditorImage() {
    const auto generation = capture_generation;
    if (!target || MessageBoxW(main_window,
        L"A imagem da janela inteira será salva no seu perfil do Windows. Abra-a no editor e apague o arquivo ao terminar. Deseja continuar?",
        L"MonitorIA VIP", MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION) != IDYES) return;

    wchar_t folder[MAX_PATH]{};
    if (FAILED(SHGetFolderPathW(main_window, CSIDL_LOCAL_APPDATA, nullptr, SHGFP_TYPE_CURRENT, folder))) throw ::winrt::hresult_error(E_FAIL);
    std::wstring root(folder);
    if (root.size() < 3 || root[1] != L':' || root[2] != L'\\' ||
            GetDriveTypeW(root.substr(0, 3).c_str()) != DRIVE_FIXED) throw ::winrt::hresult_error(E_FAIL);
    auto isLocalDirectory = [](std::wstring const& directory) {
        const auto attributes = GetFileAttributesW(directory.c_str());
        if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY) ||
            (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
        const auto handle = CreateFileW(directory.c_str(), 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
        if (handle == INVALID_HANDLE_VALUE) return false;
        wchar_t resolved[MAX_PATH + 8]{};
        const auto length = GetFinalPathNameByHandleW(handle, resolved, ARRAYSIZE(resolved), FILE_NAME_NORMALIZED);
        CloseHandle(handle);
        const auto expected = std::wstring(L"\\\\?\\") + directory;
        return length && length < ARRAYSIZE(resolved) && _wcsicmp(expected.c_str(), resolved) == 0;
    };
    for (auto name : { L"MonitorIA-VIP", L"Homologacao" }) {
        if (!isLocalDirectory(root)) throw ::winrt::hresult_error(E_FAIL);
        root += L"\\" + std::wstring(name);
        if (!CreateDirectoryW(root.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) ::winrt::throw_last_error();
    }
    if (!isLocalDirectory(root)) throw ::winrt::hresult_error(E_FAIL);
    GUID export_id{};
    ::winrt::check_hresult(CoCreateGuid(&export_id));
    wchar_t id[40]{};
    if (!StringFromGUID2(export_id, id, ARRAYSIZE(id))) throw ::winrt::hresult_error(E_FAIL);
    const auto destination = root + L"\\mosaico-" + id + L".bmp";

    if (capture_generation != generation || !session_available || !authorized || !SameWindow() ||
            !IsCandidate(target) || pixels.empty()) {
        SetWindowTextW(status_label, L"Aguarde uma imagem atual da janela autorizada.");
        return;
    }
    const auto& frame = pixels;
    BITMAPINFOHEADER info{};
    info.biSize = sizeof(info);
    info.biWidth = pixel_width;
    info.biHeight = -pixel_height;
    info.biPlanes = 1;
    info.biBitCount = 32;
    info.biSizeImage = static_cast<DWORD>(frame.size());
    BITMAPFILEHEADER file{};
    file.bfType = 0x4d42;
    file.bfOffBits = sizeof(file) + sizeof(info);
    file.bfSize = file.bfOffBits + info.biSizeImage;
    const auto handle = CreateFileW(destination.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (handle == INVALID_HANDLE_VALUE) {
        SetWindowTextW(status_label, L"Escolha um novo nome de arquivo em uma pasta particular.");
        return;
    }
    DWORD size{};
    const bool saved = WriteFile(handle, &file, sizeof(file), &size, nullptr) && size == sizeof(file) &&
        WriteFile(handle, &info, sizeof(info), &size, nullptr) && size == sizeof(info) &&
        WriteFile(handle, frame.data(), info.biSizeImage, &size, nullptr) && size == info.biSizeImage &&
        FlushFileBuffers(handle);
    CloseHandle(handle);
    if (!saved) {
        DeleteFileW(destination.c_str());
        SetWindowTextW(status_label, L"Não foi possível salvar a imagem.");
        return;
    }
    SetWindowTextW(status_label, L"Imagem salva. Abra o arquivo BMP no editor local.");
    ShellExecuteW(main_window, L"open", root.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
}

int Scaled(HWND window, int pixels) {
    const auto dpi = GetDpiForWindow(window);
    return MulDiv(pixels, dpi ? static_cast<int>(dpi) : 96, 96);
}

void PlaceControls(HWND window) {
    const auto move = [window](int id, int x, int y, int w, int h) {
        MoveWindow(GetDlgItem(window, id), Scaled(window, x), Scaled(window, y),
            Scaled(window, w), Scaled(window, h), TRUE);
    };
    move(list_id, 12, 12, compact_selector ? 443 : 330, 124);
    move(refresh_id, 12, 145, 107, 30);
    move(capture_id, 123, 145, 112, 30);
    move(stop_id, 239, 145, 70, 30);
    move(save_id, 314, 145, 193, 30);
    move(diagnostic_id, 512, 145, 164, 30);
    RECT client{};
    GetClientRect(window, &client);
    MoveWindow(status_label, Scaled(window, 12), Scaled(window, 185),
        std::max(0, static_cast<int>(client.right) - Scaled(window, 24)), Scaled(window, 31), TRUE);
}

LRESULT CALLBACK WindowProc(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
    switch (message) {
    case WM_CREATE:
        main_window = hwnd;
        window_list = CreateWindowExW(WS_EX_CLIENTEDGE, L"LISTBOX", L"",
            WS_CHILD | WS_VISIBLE | WS_VSCROLL | LBS_NOTIFY | WS_TABSTOP,
            12, 12, 330, 124, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(list_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Atualizar janelas", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            12, 145, 107, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(refresh_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", compact_selector ? L"Autorizar janela" : L"Autorizar prévia", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            123, 145, 112, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(capture_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Parar", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            239, 145, 70, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(stop_id)), nullptr, nullptr);
        save_button = CreateWindowW(L"BUTTON", L"Salvar imagem para editar", WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
            314, 145, 193, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(save_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Copiar diagnóstico", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            512, 145, 164, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(diagnostic_id)), nullptr, nullptr);
        status_label = CreateWindowW(L"STATIC", L"Selecione a janela onde vê suas câmeras.",
            WS_CHILD | WS_VISIBLE, 12, 185, 580, 24, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(status_id)), nullptr, nullptr);
        if (compact_selector) {
            for (const auto id : { stop_id, save_id, diagnostic_id }) ShowWindow(GetDlgItem(hwnd, id), SW_HIDE);
        }
        PlaceControls(hwnd);
        RefreshWindows();
        if (!SetTimer(hwnd, 1, 100, nullptr)) return -1;
        if (!WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)) return -1;
        return 0;
    case WM_COMMAND:
        if (LOWORD(wparam) == diagnostic_id) CopyDiagnostics();
        if (LOWORD(wparam) == refresh_id) RefreshWindows();
        if (LOWORD(wparam) == save_id) {
            try { SaveEditorImage(); }
            catch (...) { SetWindowTextW(status_label, L"Não foi possível salvar a imagem."); }
        }
        if (LOWORD(wparam) == stop_id) StopCapture(L"Prévia interrompida.");
        if (LOWORD(wparam) == capture_id) {
            const auto selected = SendMessageW(window_list, LB_GETCURSEL, 0, 0);
            if (selected != LB_ERR) {
                const auto index = SendMessageW(window_list, LB_GETITEMDATA, selected, 0);
                if (index >= 0 && static_cast<std::size_t>(index) < windows.size()) StartCapture(windows[index]);
            }
        }
        return 0;
    case WM_WTSSESSION_CHANGE:
        if (wparam == WTS_SESSION_LOCK || wparam == WTS_SESSION_LOGOFF ||
            wparam == WTS_CONSOLE_DISCONNECT || wparam == WTS_REMOTE_DISCONNECT) {
            session_available = false;
            if (target) RecordFailure(L"session.unavailable", E_ABORT);
            editor_stream.ReportInterruption(4);
            StopCapture(L"Sessão do Windows indisponível. Autorize uma nova prévia.");
        } else if (wparam == WTS_SESSION_UNLOCK || wparam == WTS_CONSOLE_CONNECT || wparam == WTS_REMOTE_CONNECT) {
            session_available = true;
        }
        return 0;
    case WM_TIMER:
        PollCapture();
        editor_stream.CheckAuthorization(authorized && session_available && !paused && first_frame && SameWindow());
        return 0;
    case WM_DPICHANGED: {
        const auto* bounds = reinterpret_cast<RECT const*>(lparam);
        SetWindowPos(hwnd, nullptr, bounds->left, bounds->top, bounds->right - bounds->left,
            bounds->bottom - bounds->top, SWP_NOZORDER | SWP_NOACTIVATE);
        PlaceControls(hwnd);
        InvalidateRect(hwnd, nullptr, TRUE);
        return 0;
    }
    case WM_SIZE:
        if (status_label) PlaceControls(hwnd);
        return 0;
    case WM_GETMINMAXINFO: {
        auto* limits = reinterpret_cast<MINMAXINFO*>(lparam);
        limits->ptMinTrackSize.x = Scaled(hwnd, compact_selector ? 490 : 710);
        limits->ptMinTrackSize.y = Scaled(hwnd, compact_selector ? 283 : 385);
        return 0;
    }
    case capture_closed:
        if (wparam == capture_generation) {
            RecordFailure(L"GraphicsCaptureItem.Closed", E_HANDLE);
            editor_stream.ReportInterruption(5);
            StopCapture(L"A janela autorizada foi fechada. Autorize uma nova prévia.");
        }
        return 0;
    case WM_PAINT: {
        PAINTSTRUCT paint{};
        auto dc = BeginPaint(hwnd, &paint);
        if (compact_selector) { EndPaint(hwnd, &paint); return 0; }
        RECT client{};
        GetClientRect(hwnd, &client);
        const LONG margin = Scaled(hwnd, 12), image_top = Scaled(hwnd, 224);
        RECT area{ margin, image_top, std::max(margin, client.right - margin), std::max(image_top, client.bottom - margin) };
        FillRect(dc, &area, static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
        {
            if (!pixels.empty() && pixel_width > 0 && pixel_height > 0 && area.right > area.left && area.bottom > area.top) {
                BITMAPINFO info{};
                info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
                info.bmiHeader.biWidth = pixel_width;
                info.bmiHeader.biHeight = -pixel_height;
                info.bmiHeader.biPlanes = 1;
                info.bmiHeader.biBitCount = 32;
                const double scale = std::min(
                    double(area.right - area.left) / pixel_width, double(area.bottom - area.top) / pixel_height);
                StretchDIBits(dc, area.left, area.top, int(pixel_width * scale), int(pixel_height * scale), 0, 0,
                    pixel_width, pixel_height, pixels.data(), &info, DIB_RGB_COLORS, SRCCOPY);
            }
        }
        EndPaint(hwnd, &paint);
        return 0;
    }
    case editor_disconnected:
        DestroyWindow(hwnd);
        return 0;
    case WM_DESTROY:
        KillTimer(hwnd, 1);
        WTSUnRegisterSessionNotification(hwnd);
        StopCapture(L"Prévia encerrada.");
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, message, wparam, lparam);
}
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    try { ::winrt::init_apartment(::winrt::apartment_type::single_threaded); }
    catch (...) { return 1; }
    wchar_t compact[2]{};
    compact_selector = GetEnvironmentVariableW(L"MONITORIA_VIP_COMPACT_CAPTURE", compact, 2) == 1 && compact[0] == L'1';
    WNDCLASSEXW shape{};
    shape.cbSize = sizeof(shape);
    shape.lpfnWndProc = WindowProc;
    shape.hInstance = instance;
    shape.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    shape.hIcon = (HICON)LoadImageW(instance, MAKEINTRESOURCEW(VIP_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXICON), GetSystemMetrics(SM_CYICON), LR_DEFAULTCOLOR);
    shape.hIconSm = (HICON)LoadImageW(instance, MAKEINTRESOURCEW(VIP_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
    shape.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    shape.lpszClassName = L"MonitorIAVIPMosaicPreview";
    if (!RegisterClassExW(&shape)) return 1;
    const auto window = CreateWindowW(shape.lpszClassName, compact_selector ? L"Selecione a janela das câmeras — MonitorIA VIP" : L"MonitorIA VIP Mosaico " VIP_APP_VERSION_WIDE L" — Prévia de janela",
        WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT,
        MulDiv(compact_selector ? 490 : 800, GetDpiForSystem(), 96), MulDiv(compact_selector ? 283 : 650, GetDpiForSystem(), 96), nullptr, nullptr, instance, nullptr);
    if (!window) return 1;
    try { editor_stream.Start(window, editor_disconnected); } catch (...) {}
    ShowWindow(window, show);
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    UnregisterClassW(shape.lpszClassName, instance);
    if (shape.hIconSm) DestroyIcon(shape.hIconSm);
    if (shape.hIcon) DestroyIcon(shape.hIcon);
    return 0;
}
