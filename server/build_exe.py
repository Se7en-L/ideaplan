# -*- coding: utf-8 -*-
"""把 server.py 打包成 exe：双击就能启动，办公电脑不需要装 Python。

前提（只在开发机上做一次）：
    py -3.12 -m pip install pyinstaller
用法：
    py -3.12 server/build_exe.py
产出：
    <程序根目录>/数字化工作台/数字化工作台.exe，以及同目录下的 _internal 文件夹。两者必须一起拷贝。

说明：
  - 页面 dist/workbench.html 不打进 exe，运行时从磁盘读。所以只改页面时覆盖那个文件就行，不用重新打包。
  - 用 onedir 形式（exe 加一个 _internal 文件夹），不用单个 exe：启动快，也更不容易被杀毒软件误报。
  - 打包时排除用不到的大模块（tkinter 等），让体积小一些。
"""
import os
import shutil
import subprocess
import sys

NAME = '数字化工作台'
EXCLUDES = ['tkinter', 'unittest', 'test', 'xmlrpc', 'pdb', 'doctest', 'pydoc']


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    if not os.path.isfile(os.path.join(root, 'dist', 'workbench.html')):
        sys.exit('找不到 dist/workbench.html，请先执行：node build.js')
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        sys.exit('没有安装 PyInstaller。请先执行：py -3.12 -m pip install pyinstaller')

    build = os.path.join(root, 'build', 'pyinstaller')   # 中间文件，不随程序发布
    out = os.path.join(root, NAME)
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(build, exist_ok=True)

    cmd = [sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--windowed', '--name', NAME]
    icon = os.path.join(here, 'workbench.ico')
    if os.path.isfile(icon):
        cmd += ['--icon', icon]
    for module in EXCLUDES:
        cmd += ['--exclude-module', module]
    cmd += ['--distpath', root, '--workpath', build, '--specpath', build, os.path.join(here, 'server.py')]
    print('正在打包，第一次可能要一两分钟……')
    try:
        subprocess.check_call(cmd)
    except subprocess.CalledProcessError as e:
        sys.exit('打包失败（退出码 %s）。上面的输出里有原因。' % (e.returncode,))

    exe = os.path.join(out, NAME + '.exe')
    if not os.path.isfile(exe):
        sys.exit('打包结束了，但没找到 ' + exe)
    total = 0
    for folder, _, names in os.walk(out):
        for name in names:
            total += os.path.getsize(os.path.join(folder, name))
    print('')
    print('已生成 ' + exe)
    print('  整个目录 %.1f MB，要和旁边的 _internal 文件夹一起拷贝。' % (total / 1024.0 / 1024.0))
    print('  带进内网：py -3.12 server/build_exe.py 之后执行 node pack.js --exe，或者单独拷贝这个目录。')


if __name__ == '__main__':
    main()
