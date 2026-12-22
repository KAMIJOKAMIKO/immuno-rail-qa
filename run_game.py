"""
《免疫星轨 Immuno-Rail》本地一键启动服务
运行后会自动在本地开启 HTTP 服务并弹出浏览器试玩网页版 Demo。
"""
import functools
import http.server
import socketserver
import threading
import time
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
PORT = 8000


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        # 仅保留关键访问日志，避免终端刷屏
        if args and str(args[0]).startswith("GET /index.html"):
            super().log_message(format, *args)


def main():
    handler = functools.partial(QuietHandler, directory=str(ROOT_DIR))
    socketserver.TCPServer.allow_reuse_address = True

    with socketserver.TCPServer(("127.0.0.1", PORT), handler) as httpd:
        url = f"http://127.0.0.1:{PORT}/index.html"
        print("=" * 60)
        print("  免疫星轨 Immuno-Rail · 游戏 Demo & QA 调试靶场已启动")
        print(f"  浏览器访问地址: {url}")
        print("  按 Ctrl+C 可随时停止服务")
        print("=" * 60)

        def _open():
            time.sleep(0.5)
            webbrowser.open(url)

        threading.Thread(target=_open, daemon=True).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\n服务已停止。")


if __name__ == "__main__":
    main()
