# Security work on Windows

You can keep a report here without setting up a model. Use it for a project of your own or one
you have permission to review.

![Three open findings and two fixed ones in the same project](images/windows/security.jpg)

## Your first finding

1. Open **Security work** and click **New finding**. Give the project a name and the finding a
   title. Those are the only two things you have to fill in.
2. If you know the file, put in a name relative to the project, such as `src\sync.js`, and the
   line number. Manyrein uses them in the report. It never opens the file.
3. Write down what you saw and how to fix it. Leave passwords, keys and personal data out.
4. Give a CWE number if you have one. For example, enter `532` for sensitive information in a
   log. If you also have a CVSS 4.0 vector, paste it in. Manyrein looks up the name of the
   weakness and works out the score on your computer.
5. Click **Save finding**. Click its title to read the details. Click **Edit** to change them.

Give the next finding the same project name to add it to the report. Type a new name to start
another report. To move a finding, change the project name under **Edit**.

## What goes into a report

Choose the project at the top. The tabs change what you see. Both downloads always cover the
whole project.

- **Download report** saves a Markdown file with the open findings and the ones you fixed.
- **Download SARIF** saves the open ones in SARIF 2.1.0. An editor can use the file and line
  number to show where a finding belongs.

Once you have checked a fix, click **Mark fixed**. It stays in the first file and drops out of
the second the next time you save them. **Reopen** puts it back.

The findings and their status come from you. Manyrein keeps them in `local-reports.json` in
its data folder, separate from the conversations. It leaves them out of model requests. Check
your notes again before sharing a report.

## Things you can check without a model

Under [Tools](tools.md#offline-checks), click **Try it** next to **Plan against threats**.
Describe what you want to build and you get questions about the design, even before you have
a project folder. Once you have code, you can list the packages in a build, check a file's
checksum, read a certificate and look up a weakness and its usual fix.

The Windows app leaves out engagements, scanners, automatic proof replay and key recovery.
