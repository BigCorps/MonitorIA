#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <strsafe.h>
#include <wchar.h>

static int show_failure(const wchar_t *message) {
    MessageBoxW(NULL, message, L"MonitorIA VIP Mosaico", MB_OK | MB_ICONERROR);
    return 1;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR arguments, int show) {
    (void)instance;
    (void)previous;
    (void)arguments;
    (void)show;
    wchar_t folder[32768], node[32768], command[32768];
    DWORD length = GetModuleFileNameW(NULL, folder, ARRAYSIZE(folder));
    if (!length || length >= ARRAYSIZE(folder)) {
        return show_failure(L"Não foi possível localizar a instalação.");
    }
    wchar_t *separator = wcsrchr(folder, L'\\');
    if (!separator) return show_failure(L"Não foi possível localizar a instalação.");
    *separator = L'\0';
    if (FAILED(StringCchPrintfW(node, ARRAYSIZE(node), L"%s\\runtime\\node.exe", folder)) ||
        FAILED(StringCchPrintfW(command, ARRAYSIZE(command), L"\"%s\" \"%s\\runtime\\start.cjs\"", node, folder))) {
        return show_failure(L"O caminho da instalação é longo demais.");
    }

    STARTUPINFOW startup = {0};
    PROCESS_INFORMATION process = {0};
    startup.cb = sizeof(startup);
    if (!CreateProcessW(node, command, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, folder, &startup, &process)) {
        return show_failure(L"Não foi possível abrir a MonitorIA VIP Mosaico.");
    }
    CloseHandle(process.hThread);
    DWORD result = 1;
    if (WaitForSingleObject(process.hProcess, INFINITE) == WAIT_OBJECT_0) {
        GetExitCodeProcess(process.hProcess, &result);
    }
    CloseHandle(process.hProcess);
    if (result) {
        return show_failure(L"Não foi possível abrir o editor. Verifique se o Microsoft Edge está instalado e tente novamente.");
    }
    return 0;
}
