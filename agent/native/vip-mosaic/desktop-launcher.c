#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <strsafe.h>
#include <wchar.h>
#include "mosaic-resource.h"

#define SHOW_DESKTOP (WM_APP + 1)
#define TRAY_EVENT (WM_APP + 2)

static const wchar_t window_class[] = L"MonitorIAVIPMosaicDesktop";
static HANDLE runtime_process, runtime_input, runtime_notice, runtime_job;
static NOTIFYICONDATAW tray;
static UINT taskbar_created;
static BOOL quitting, tray_added;
static ULONGLONG shutdown_at;

static int show_failure(const wchar_t *message) {
    MessageBoxW(NULL, message, L"MonitorIA VIP Mosaico", MB_OK | MB_ICONERROR);
    return 1;
}

static void send_command(const char *command, DWORD size) {
    DWORD written;
    if (runtime_input) WriteFile(runtime_input, command, size, &written, NULL);
}

static BOOL CALLBACK find_editor(HWND candidate, LPARAM found) {
    static const wchar_t editor_title[] = L"MonitorIA VIP Mosaico";
    wchar_t title[128], class_name[64];
    if (!IsWindowVisible(candidate) || !GetClassNameW(candidate, class_name, ARRAYSIZE(class_name)) ||
            wcscmp(class_name, L"Chrome_WidgetWin_1") != 0 ||
            !GetWindowTextW(candidate, title, ARRAYSIZE(title)) ||
            wcsncmp(title, editor_title, ARRAYSIZE(editor_title) - 1) != 0) return TRUE;
    DWORD pid = 0;
    GetWindowThreadProcessId(candidate, &pid);
    HANDLE process = pid ? OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid) : NULL;
    BOOL belongs = FALSE;
    if (process) {
        IsProcessInJob(process, runtime_job, &belongs);
        CloseHandle(process);
    }
    if (!belongs) return TRUE;
    *(HWND *)found = candidate;
    return FALSE;
}

// The private child pipe carries a single allowlisted byte per transition.
static void poll_notice(void) {
    if (!runtime_notice || !tray_added || quitting) return;
    DWORD available = 0, read = 0;
    char code;
    if (!PeekNamedPipe(runtime_notice, NULL, 0, NULL, &available, NULL) || !available ||
            !ReadFile(runtime_notice, &code, 1, &read, NULL) || read != 1) return;
    const wchar_t *message = NULL;
    switch (code) {
    case 'C': message = L"Abra a janela das câmeras e confira se ela continua autorizada."; break;
    case 'I': message = L"A MonitorIA está tentando recuperar a comunicação."; break;
    case 'V': message = L"Confira se a janela ainda mostra as mesmas câmeras."; break;
    case 'P': message = L"Confira o processamento no aplicativo da MonitorIA."; break;
    case 'E': message = L"Há acontecimentos aguardando envio. A MonitorIA tentará novamente."; break;
    case 'S': message = L"Parte das câmeras está indisponível. Confira o painel VIP."; break;
    case 'R': message = L"A MonitorIA voltou a monitorar as câmeras."; break;
    default: return;
    }
    NOTIFYICONDATAW notice = tray;
    notice.uFlags = NIF_INFO;
    notice.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
    StringCchCopyW(notice.szInfoTitle, ARRAYSIZE(notice.szInfoTitle), L"MonitorIA VIP Mosaico");
    StringCchCopyW(notice.szInfo, ARRAYSIZE(notice.szInfo), message);
    Shell_NotifyIconW(NIM_MODIFY, &notice);
}

static LRESULT CALLBACK tray_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    if (taskbar_created && message == taskbar_created && !quitting) {
        tray_added = Shell_NotifyIconW(NIM_ADD, &tray);
        return 0;
    }
    switch (message) {
    case SHOW_DESKTOP:
        if (!quitting) {
            HWND editor = NULL;
            EnumWindows(find_editor, (LPARAM)&editor);
            if (editor) {
                if (IsIconic(editor)) ShowWindowAsync(editor, SW_RESTORE);
                if (!SetForegroundWindow(editor)) FlashWindow(editor, TRUE);
            } else {
                send_command("show\n", 5);
            }
        }
        return 0;
    case TRAY_EVENT:
        if (lparam == WM_LBUTTONDBLCLK) {
            PostMessageW(window, SHOW_DESKTOP, 0, 0);
        } else if (lparam == WM_RBUTTONUP) {
            POINT point;
            HMENU menu = CreatePopupMenu();
            if (!menu) return 0;
            AppendMenuW(menu, MF_STRING, 1, L"Abrir a MonitorIA VIP");
            AppendMenuW(menu, MF_STRING, 2, L"Encerrar");
            if (GetCursorPos(&point)) {
                SetForegroundWindow(window);
                UINT choice = (UINT)TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                    point.x, point.y, 0, window, NULL);
                if (choice == 1) PostMessageW(window, SHOW_DESKTOP, 0, 0);
                else if (choice == 2) PostMessageW(window, WM_CLOSE, 0, 0);
                PostMessageW(window, WM_NULL, 0, 0);
            }
            DestroyMenu(menu);
        }
        return 0;
    case WM_CLOSE:
        if (!quitting) {
            quitting = TRUE;
            shutdown_at = GetTickCount64() + 5000;
            send_command("quit\n", 5);
        }
        return 0;
    case WM_TIMER:
        if (WaitForSingleObject(runtime_process, 0) != WAIT_TIMEOUT ||
                (quitting && GetTickCount64() >= shutdown_at)) {
            DestroyWindow(window);
        } else if (!tray_added && !quitting) {
            tray_added = Shell_NotifyIconW(NIM_ADD, &tray);
        }
        poll_notice();
        return 0;
    case WM_DESTROY:
        KillTimer(window, 1);
        Shell_NotifyIconW(NIM_DELETE, &tray);
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR arguments, int show) {
    (void)previous;
    (void)show;
    HANDLE singleton = CreateMutexW(NULL, FALSE, L"Local\\MonitorIAVIPMosaicDesktop");
    if (!singleton) return show_failure(L"Não foi possível abrir a MonitorIA VIP Mosaico.");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        HWND existing = FindWindowW(window_class, NULL);
        if (existing && wcscmp(arguments, L"--background") != 0) PostMessageW(existing, SHOW_DESKTOP, 0, 0);
        CloseHandle(singleton);
        return 0;
    }

    wchar_t folder[32768], node[32768], command[32768];
    DWORD length = GetModuleFileNameW(NULL, folder, ARRAYSIZE(folder));
    wchar_t *separator = length && length < ARRAYSIZE(folder) ? wcsrchr(folder, L'\\') : NULL;
    if (!separator) {
        CloseHandle(singleton);
        return show_failure(L"Não foi possível localizar a instalação.");
    }
    *separator = L'\0';
    if (FAILED(StringCchPrintfW(node, ARRAYSIZE(node), L"%s\\runtime\\node.exe", folder)) ||
        FAILED(StringCchPrintfW(command, ARRAYSIZE(command), L"\"%s\" \"%s\\runtime\\start.cjs\"%s", node, folder,
            wcscmp(arguments, L"--background") == 0 ? L" --background" : L""))) {
        CloseHandle(singleton);
        return show_failure(L"O caminho da instalação é longo demais.");
    }

    SECURITY_ATTRIBUTES security = { sizeof(security), NULL, TRUE };
    HANDLE input = NULL, notice_write = NULL;
    HANDLE output = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        &security, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    PROCESS_INFORMATION process = {0};
    STARTUPINFOEXW startup = {0};
    startup.StartupInfo.cb = sizeof(startup);
    SIZE_T attributes_size = 0;
    BOOL attributes_ready = FALSE;
    HICON tray_icon = NULL;
    DWORD result = 1;

    if (output == INVALID_HANDLE_VALUE || !job ||
        !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) ||
        !CreatePipe(&input, &runtime_input, &security, 0) ||
        !SetHandleInformation(runtime_input, HANDLE_FLAG_INHERIT, 0) ||
        !CreatePipe(&runtime_notice, &notice_write, &security, 0) ||
        !SetHandleInformation(runtime_notice, HANDLE_FLAG_INHERIT, 0)) goto cleanup;

    InitializeProcThreadAttributeList(NULL, 1, 0, &attributes_size);
    startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, attributes_size);
    if (!startup.lpAttributeList ||
        !InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &attributes_size)) goto cleanup;
    attributes_ready = TRUE;
    HANDLE child_handles[] = { input, output, notice_write };
    if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            child_handles, sizeof(child_handles), NULL, NULL)) goto cleanup;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = input;
    startup.StartupInfo.hStdOutput = notice_write;
    startup.StartupInfo.hStdError = output;
    if (!CreateProcessW(node, command, NULL, NULL, TRUE,
            CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT,
            NULL, folder, &startup.StartupInfo, &process)) goto cleanup;
    CloseHandle(input);
    input = NULL;
    CloseHandle(notice_write);
    notice_write = NULL;
    CloseHandle(output);
    output = INVALID_HANDLE_VALUE;
    if (!AssignProcessToJobObject(job, process.hProcess)) goto cleanup;
    runtime_process = process.hProcess;
    runtime_job = job;

    WNDCLASSW window_definition = {0};
    window_definition.hInstance = instance;
    window_definition.lpfnWndProc = tray_proc;
    window_definition.lpszClassName = window_class;
    if (!RegisterClassW(&window_definition)) goto cleanup;
    HWND window = CreateWindowExW(WS_EX_TOOLWINDOW, window_class, L"MonitorIA VIP Mosaico",
        WS_POPUP, 0, 0, 0, 0, NULL, NULL, instance, NULL);
    if (!window) goto cleanup;
    taskbar_created = RegisterWindowMessageW(L"TaskbarCreated");
    tray.cbSize = sizeof(tray);
    tray.hWnd = window;
    tray.uID = 1;
    tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    tray.uCallbackMessage = TRAY_EVENT;
    tray_icon = (HICON)LoadImageW(instance, MAKEINTRESOURCEW(VIP_APP_ICON), IMAGE_ICON,
        GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_DEFAULTCOLOR);
    tray.hIcon = tray_icon ? tray_icon : LoadIconW(instance, MAKEINTRESOURCEW(VIP_APP_ICON));
    StringCchCopyW(tray.szTip, ARRAYSIZE(tray.szTip), L"MonitorIA VIP Mosaico");
    tray_added = Shell_NotifyIconW(NIM_ADD, &tray);
    if (!SetTimer(window, 1, 250, NULL) ||
            ResumeThread(process.hThread) == (DWORD)-1) {
        DestroyWindow(window);
        goto cleanup;
    }

    MSG message;
    while (GetMessageW(&message, NULL, 0, 0) > 0) {
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    if (quitting) result = 0;
    else if (!GetExitCodeProcess(process.hProcess, &result) || result == STILL_ACTIVE) result = 1;

cleanup:
    if (tray_icon) DestroyIcon(tray_icon);
    if (process.hProcess) {
        if (WaitForSingleObject(process.hProcess, 0) == WAIT_TIMEOUT) TerminateProcess(process.hProcess, 1);
        CloseHandle(process.hProcess);
        CloseHandle(process.hThread);
    }
    if (attributes_ready) DeleteProcThreadAttributeList(startup.lpAttributeList);
    if (startup.lpAttributeList) HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
    if (runtime_input) CloseHandle(runtime_input);
    if (runtime_notice) CloseHandle(runtime_notice);
    if (notice_write) CloseHandle(notice_write);
    if (input) CloseHandle(input);
    if (output != INVALID_HANDLE_VALUE) CloseHandle(output);
    if (job) CloseHandle(job);
    CloseHandle(singleton);
    return result ? show_failure(L"Não foi possível iniciar a MonitorIA VIP Mosaico. Verifique se o Microsoft Edge está instalado.") : 0;
}
