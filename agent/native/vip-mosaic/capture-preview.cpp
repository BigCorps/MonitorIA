#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <d3d11.h>
#include <dwmapi.h>
#include <wtsapi32.h>
#include <dxgi1_2.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

using namespace winrt;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;
using NativeDxgiAccess = ::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;

namespace {
constexpr int refresh_id = 101, capture_id = 102, stop_id = 103, save_id = 104;
constexpr UINT capture_problem = WM_APP + 1, capture_ready = WM_APP + 2;
std::atomic<std::uint32_t> capture_generation{};
HWND main_window{}, window_list{}, status_label{}, save_button{};
std::vector<HWND> windows;
std::mutex pixels_lock;
std::vector<std::uint8_t> pixels;
int pixel_width{}, pixel_height{};
HWND target{};
DWORD target_pid{};
HANDLE target_process{};
Direct3D11CaptureFramePool pool{ nullptr };
GraphicsCaptureSession session{ nullptr };
GraphicsCaptureItem item{ nullptr };
event_token frame_event{}, closed_event{};
com_ptr<ID3D11Device> device;
com_ptr<ID3D11DeviceContext> context;
com_ptr<ID3D11Texture2D> staging;
std::uint64_t last_preview{}, capture_started{};

void ClearPreview() {
    {
        std::lock_guard<std::mutex> lock(pixels_lock);
        pixels.clear();
        pixel_width = pixel_height = 0;
    }
    InvalidateRect(main_window, nullptr, FALSE);
}

void StopCapture(wchar_t const* message) {
    ++capture_generation;
    try { if (pool && frame_event.value) pool.FrameArrived(frame_event); } catch (...) {}
    try { if (session) session.Close(); } catch (...) {}
    try { if (pool) pool.Close(); } catch (...) {}
    try { if (item && closed_event.value) item.Closed(closed_event); } catch (...) {}
    frame_event = {};
    closed_event = {};
    session = nullptr;
    pool = nullptr;
    item = nullptr;
    if (target_process) CloseHandle(target_process);
    target_process = nullptr;
    target = nullptr;
    target_pid = 0;
    {
        // Serialize device cleanup with an in-flight copy on the free-threaded pool.
        std::lock_guard<std::mutex> lock(pixels_lock);
        staging = nullptr;
        last_preview = 0;
    }
    ClearPreview();
    EnableWindow(save_button, FALSE);
    SetWindowTextW(status_label, message);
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

void StartCapture(HWND hwnd) {
    StopCapture(L"Selecione uma janela e autorize a prévia local.");
    try {
        if (!IsCandidate(hwnd) || !GraphicsCaptureSession::IsSupported()) {
            SetWindowTextW(status_label, L"A captura de janela está indisponível neste Windows.");
            return;
        }
        GetWindowThreadProcessId(hwnd, &target_pid);
        target_process = OpenProcess(SYNCHRONIZE, FALSE, target_pid);
        if (!target_process) throw_last_error();
        wchar_t title[240]{};
        GetWindowTextW(hwnd, title, ARRAYSIZE(title));
        const auto consent = std::wstring(L"Autoriza a prévia local da janela abaixo?\n\n") + title;
        if (MessageBoxW(main_window, consent.c_str(), L"MonitorIA VIP",
            MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION) != IDYES) {
            StopCapture(L"Autorização da prévia cancelada.");
            return;
        }
        DWORD selected_pid{};
        GetWindowThreadProcessId(hwnd, &selected_pid);
        if (!IsCandidate(hwnd) || selected_pid != target_pid ||
            WaitForSingleObject(target_process, 0) != WAIT_TIMEOUT) throw hresult_invalid_argument();
        auto interop = get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
        check_hresult(interop->CreateForWindow(hwnd, guid_of<GraphicsCaptureItem>(), put_abi(item)));
        const auto size = item.Size();
        if (size.Width < 1 || size.Height < 1 || size.Width > 8192 || size.Height > 8192 ||
            static_cast<std::int64_t>(size.Width) * size.Height > 16'777'216) throw hresult_invalid_argument();
        target = hwnd;

        if (!device) {
            check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, context.put()));
        }
        const auto dxgi = device.as<IDXGIDevice>();
        com_ptr<::IInspectable> inspectable;
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
        const auto projected = inspectable.as<IDirect3DDevice>();
        pool = Direct3D11CaptureFramePool::CreateFreeThreaded(projected, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size);

        const auto generation = capture_generation.load();
        frame_event = pool.FrameArrived([size, generation](Direct3D11CaptureFramePool const& sender, winrt::Windows::Foundation::IInspectable const&) noexcept {
            try {
                const auto frame = sender.TryGetNextFrame();
                if (!frame) return;
                const auto content = frame.ContentSize();
                if (content.Width != size.Width || content.Height != size.Height) {
                    PostMessageW(main_window, capture_problem, generation, 0);
                    return;
                }
                std::lock_guard<std::mutex> lock(pixels_lock);
                const auto now = GetTickCount64();
                if (capture_generation.load() != generation || now - last_preview < 200) return;
                const bool first = last_preview == 0;
                const auto accessor = frame.Surface().as<NativeDxgiAccess>();
                com_ptr<ID3D11Texture2D> texture;
                check_hresult(accessor->GetInterface(__uuidof(ID3D11Texture2D), texture.put_void()));
                if (!staging) {
                    D3D11_TEXTURE2D_DESC desc{};
                    texture->GetDesc(&desc);
                    desc.Usage = D3D11_USAGE_STAGING;
                    desc.BindFlags = 0;
                    desc.MiscFlags = 0;
                    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
                    check_hresult(device->CreateTexture2D(&desc, nullptr, staging.put()));
                }
                context->CopyResource(staging.get(), texture.get());
                const auto pitch = static_cast<std::size_t>(size.Width) * 4;
                pixels.resize(pitch * static_cast<std::size_t>(size.Height));
                D3D11_MAPPED_SUBRESOURCE mapping{};
                check_hresult(context->Map(staging.get(), 0, D3D11_MAP_READ, 0, &mapping));
                if (!mapping.pData || mapping.RowPitch < pitch) {
                    context->Unmap(staging.get(), 0);
                    throw hresult_invalid_argument();
                }
                for (int row = 0; row < size.Height; row++) {
                    std::memcpy(pixels.data() + row * pitch,
                        static_cast<std::uint8_t const*>(mapping.pData) + row * mapping.RowPitch, pitch);
                }
                context->Unmap(staging.get(), 0);
                pixel_width = size.Width;
                pixel_height = size.Height;
                last_preview = now;
                if (first) PostMessageW(main_window, capture_ready, generation, 0);
                InvalidateRect(main_window, nullptr, FALSE);
            } catch (...) {
                PostMessageW(main_window, capture_problem, generation, 0);
            }
        });
        closed_event = item.Closed([generation](GraphicsCaptureItem const&, winrt::Windows::Foundation::IInspectable const&) noexcept {
            PostMessageW(main_window, capture_problem, generation, 0);
        });
        session = pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled(false);
        capture_started = GetTickCount64();
        session.StartCapture();
        SetWindowTextW(status_label, L"Prévia local autorizada. Aguarde uma imagem.");
    } catch (...) { StopCapture(L"Não conseguimos abrir a janela. Selecione-a novamente."); }
}

void SaveEditorImage() {
    const auto generation = capture_generation.load();
    if (!target || MessageBoxW(main_window,
        L"A imagem da janela inteira será salva no seu perfil do Windows. Abra-a no editor e apague o arquivo ao terminar. Deseja continuar?",
        L"MonitorIA VIP", MB_YESNO | MB_DEFBUTTON2 | MB_ICONQUESTION) != IDYES) return;

    wchar_t folder[MAX_PATH]{};
    if (FAILED(SHGetFolderPathW(main_window, CSIDL_LOCAL_APPDATA, nullptr, SHGFP_TYPE_CURRENT, folder))) throw hresult_error(E_FAIL);
    std::wstring root(folder);
    if (root.size() < 3 || root[1] != L':' || root[2] != L'\\' ||
            GetDriveTypeW(root.substr(0, 3).c_str()) != DRIVE_FIXED) throw hresult_error(E_FAIL);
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
        if (!isLocalDirectory(root)) throw hresult_error(E_FAIL);
        root += L"\\" + std::wstring(name);
        if (!CreateDirectoryW(root.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS) throw_last_error();
    }
    if (!isLocalDirectory(root)) throw hresult_error(E_FAIL);
    GUID export_id{};
    check_hresult(CoCreateGuid(&export_id));
    wchar_t id[40]{};
    if (!StringFromGUID2(export_id, id, ARRAYSIZE(id))) throw hresult_error(E_FAIL);
    const auto destination = root + L"\\mosaico-" + id + L".bmp";

    DWORD pid{};
    if (!target || !GetWindowThreadProcessId(target, &pid) || !IsCandidate(target) || pid != target_pid ||
            WaitForSingleObject(target_process, 0) != WAIT_TIMEOUT) return;
    std::vector<std::uint8_t> frame;
    BITMAPINFOHEADER info{};
    {
        std::lock_guard<std::mutex> lock(pixels_lock);
        if (capture_generation.load() != generation || !target || pixels.empty() || !last_preview ||
                GetTickCount64() - last_preview > 2500) {
            SetWindowTextW(status_label, L"Abra a janela e autorize novamente antes de salvar a imagem.");
            return;
        }
        frame = pixels;
        info.biSize = sizeof(info);
        info.biWidth = pixel_width;
        info.biHeight = -pixel_height;
        info.biPlanes = 1;
        info.biBitCount = 32;
        info.biSizeImage = static_cast<DWORD>(frame.size());
    }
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

LRESULT CALLBACK WindowProc(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
    switch (message) {
    case WM_CREATE:
        main_window = hwnd;
        window_list = CreateWindowExW(WS_EX_CLIENTEDGE, L"LISTBOX", L"",
            WS_CHILD | WS_VISIBLE | WS_VSCROLL | LBS_NOTIFY | WS_TABSTOP,
            12, 12, 330, 124, hwnd, nullptr, nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Atualizar janelas", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            12, 145, 107, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(refresh_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Autorizar prévia", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            123, 145, 112, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(capture_id)), nullptr, nullptr);
        CreateWindowW(L"BUTTON", L"Parar", WS_CHILD | WS_VISIBLE | WS_TABSTOP,
            239, 145, 70, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(stop_id)), nullptr, nullptr);
        save_button = CreateWindowW(L"BUTTON", L"Salvar imagem para editar", WS_CHILD | WS_VISIBLE | WS_TABSTOP | WS_DISABLED,
            314, 145, 193, 30, hwnd, reinterpret_cast<HMENU>(static_cast<INT_PTR>(save_id)), nullptr, nullptr);
        status_label = CreateWindowW(L"STATIC", L"Selecione a janela onde vê suas câmeras.",
            WS_CHILD | WS_VISIBLE, 12, 185, 580, 24, hwnd, nullptr, nullptr, nullptr);
        RefreshWindows();
        SetTimer(hwnd, 1, 250, nullptr);
        if (!WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION)) return -1;
        return 0;
    case WM_COMMAND:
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
            StopCapture(L"Sessão do Windows indisponível. Autorize uma nova prévia.");
        }
        return 0;
    case WM_TIMER:
        if (target) {
            DWORD pid{};
            GetWindowThreadProcessId(target, &pid);
            if (!IsCandidate(target) || pid != target_pid || WaitForSingleObject(target_process, 0) != WAIT_TIMEOUT) {
                StopCapture(L"A janela saiu de visualização. Autorize uma nova prévia.");
                return 0;
            }
            bool stale;
            {
                std::lock_guard<std::mutex> lock(pixels_lock);
                stale = GetTickCount64() - (last_preview ? last_preview : capture_started) > 2500;
            }
            if (stale) StopCapture(L"A janela deixou de enviar imagens. Abra o mosaico novamente.");
        }
        return 0;
    case capture_problem:
        if (wparam == capture_generation.load()) StopCapture(L"A janela mudou ou ficou indisponível. Autorize uma nova prévia.");
        return 0;
    case capture_ready:
        if (wparam == capture_generation.load()) {
            EnableWindow(save_button, TRUE);
            SetWindowTextW(status_label, L"Imagem recebida. Prévia apenas neste computador.");
        }
        return 0;
    case WM_PAINT: {
        PAINTSTRUCT paint{};
        auto dc = BeginPaint(hwnd, &paint);
        RECT client{};
        GetClientRect(hwnd, &client);
        RECT area{ 12, 219, std::max(12L, client.right - 12), std::max(219L, client.bottom - 12) };
        FillRect(dc, &area, static_cast<HBRUSH>(GetStockObject(BLACK_BRUSH)));
        {
            std::lock_guard<std::mutex> lock(pixels_lock);
            if (!pixels.empty() && pixel_width > 0 && pixel_height > 0) {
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
    try { init_apartment(apartment_type::single_threaded); }
    catch (...) { return 1; }
    WNDCLASSW shape{};
    shape.lpfnWndProc = WindowProc;
    shape.hInstance = instance;
    shape.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    shape.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    shape.lpszClassName = L"MonitorIAVIPMosaicPreview";
    if (!RegisterClassW(&shape)) return 1;
    const auto window = CreateWindowW(shape.lpszClassName, L"MonitorIA VIP Mosaico — Prévia de janela",
        WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 800, 650, nullptr, nullptr, instance, nullptr);
    if (!window) return 1;
    ShowWindow(window, show);
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return 0;
}
