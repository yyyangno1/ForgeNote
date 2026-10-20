package com.studynotes.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Size;
import lombok.Data;
import java.time.LocalDate;

@Data
public class TodoDTO {
    @NotBlank(message = "任务内容不能为空")
    @Size(max = 500, message = "任务内容不能超过500个字符")
    private String content;
    @Min(value = 1, message = "优先级必须为1到3")
    @Max(value = 3, message = "优先级必须为1到3")
    private Integer priority;  // 1高 2中 3低
    private LocalDate dueDate;
}
